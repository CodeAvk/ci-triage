# Gemini classifier (Gate 1, dev split)

`src/classify/gemini.ts` sends trimmed excerpts (`docs/TRIM.md`) to Gemini, several jobs per request, and asks for each job: flaky or real, a category, the line numbers that support the decision, and a one-sentence reason. Only information known when a job fails is sent: repository, workflow, job name, failing step and the excerpt. The label and the re-run outcome never are.

- Every cited line number must appear in the excerpt that job was shown. A decision with no citation, or with one that is not there, is **unsure** and is scored as **real**: calling a real bug flaky gets it ignored, so unsure falls on the safe side.
- Answers are cached per job, keyed by model, prompt version and the exact excerpt, so a re-run costs nothing.
- A hard daily cap (15 requests, counted on disk, failed attempts included) and a 7-second pause between requests keep it inside the free tier. A run that hits the cap or a 429/500/503 stops cleanly and the same command finishes later.

```
npm run classify -- --split dev [--batch 10]   # needs GEMINI_API_KEY
npm run evaluate -- --split dev                # scores every method on the same jobs
```

## Free tier, measured on 2026-11-24

`gemini-2.5-flash-lite` answered 13 requests in quick succession, then returned HTTP 429: "Quota exceeded for metric generate_content_free_tier_requests, limit: 10 ... per minute". So the free tier allows **10 requests per minute** for this model on this account; the daily limit is still not measured (earlier projects saw about 20). Each request carried 14 to 20 excerpts, about 20,000 input tokens.

## First result on dev (prompt v1, zero-shot, 2026-11-24)

Gemini answered 196 of the 198 dev jobs (it left 2 out of its replies; they are retried on a later day). All methods are scored on the same 196 jobs.

| Method | Accuracy | Macro-F1 | Flaky precision | Flaky recall | Real precision | Real recall |
|---|---|---|---|---|---|---|
| Always real | 0.653 | 0.395 | – | 0.000 | 0.653 | 1.000 |
| Keyword rules | 0.673 | 0.531 | 0.600 | 0.176 | 0.682 | 0.938 |
| Gemini 2.5 Flash-Lite, prompt v1 | 0.704 | **0.582** | **0.727** | 0.235 | 0.701 | 0.953 |

Per repository, Gemini macro-F1 (dev): pytorch/pytorch 0.648 (rules 0.696), vercel/next.js 0.453 (rules 0.370). vscode and node have 3 jobs each.

**Verdict: not good enough yet.** Gemini beats both baselines and has the best flaky precision, but its margin over the keyword rules is 5.1 points of macro-F1, half the 10 points Gate 1 asks for, and only 94.4% of its citations were found in the excerpt (the bar is 95%). This is a dev result; the held-out split has not been touched.

## What the mistakes show

- **Citations crossed between jobs.** All 11 unverifiable answers cited line numbers that belong to other jobs in the same request (the same numbers recur across jobs). With 14 to 20 jobs per request the model loses track of which excerpt a number came from. 5 of those 11 had the right label and were scored as unsure. Line ids that name the job, or smaller batches, should fix this.
- **It ignores its own rules on some clear flakes.** It called `thrown: "Exceeded timeout of 60000 ms for a test."` and an npm registry `404 Not Found` "real", although the instructions list timeouts and service errors as flaky.
- **Correlated failures look like real ones.** A group of next.js `create-next-app` test shards failed with `EPERM` or "Could not locate an example" and passed on re-run. Each looks like a genuine test failure; only seen together do they look like a shared infrastructure problem.
- **Some labels are arguable**, as noted in `docs/TRIM.md`: a `[no-ci]` title check labelled flaky in one run (it passed after the title changed between attempts) is a policy check, and the model reasonably called it real.

## Prompt v2 on dev (2026-11-26)

v2 was written after reading the v1 mistakes above, so its dev scores are optimistic; only the held-out split can confirm a gain. Changes:

- **Job-scoped citations.** Each job in a request gets a tag (J1, J2, ...) and every excerpt line is shown as `J3-L150: ...`. The model cites `"J3-L150"`, and a citation with another job's tag fails the evidence check. The reply's id is the tag too.
- **A sharper flaky definition**, listing the cases v1 got wrong: test or step timeouts, HTTP 404/5xx from registries and download hosts, killed processes, file-lock and permission errors on temporary files, logs that stop without an error.

Same model, same 15-job batches, same 196 jobs. v1 stays in the code (`--prompt v1`), and `npm run evaluate` scores every prompt version that has answers.

| Method | Accuracy | Macro-F1 | Flaky precision | Flaky recall | Citations verified |
|---|---|---|---|---|---|
| Keyword rules | 0.673 | 0.531 | 0.600 | 0.176 | – |
| Gemini, prompt v1 | 0.704 | **0.582** | 0.727 | **0.235** | 94.4% |
| Gemini, prompt v2 | 0.694 | 0.545 | **0.750** | 0.176 | **99.5%** |

Per repository, macro-F1: pytorch/pytorch 0.868 (v1 0.648, rules 0.696); vercel/next.js 0.295 (v1 0.453, rules 0.370). On next.js v2 called no job flaky at all.

**Verdict: the citation fix worked, the label did not get better.** Job-scoped ids took verified citations from 94.4% to 99.5%, above the 95% bar. Macro-F1 fell 3.7 points overall: a large gain on pytorch was cancelled by next.js.

**Why next.js collapsed: the label contradicts the model's own category.** In 16 of 196 v2 answers the category is a flaky one (network, download, timeout, runner, ...) but the label is "real"; 15 of those jobs are really flaky. Examples: an npm registry `404 Not Found` filed under "download", and `Exceeded timeout of 60000 ms` filed under "timeout", both labelled real. v1 never did this (0 of 196). Taking the label from the category instead would give macro-F1 0.673 on dev, but that rule was found by looking at these dev answers, so it is a hypothesis to test, not a result.

## Prompt v3 on dev (2026-11-27)

v3 asks for no label. The model names one of 12 categories, each defined in the prompt as a cause a re-run would clear (network, upstream-service, download, runner, timeout, flaky-test) or one it would not (test-failure, build-error, lint-or-type, config-or-policy, dependency, other). The label follows from a fixed table (`CATEGORY_LABEL`), so label and category cannot disagree. A category outside the list is not an answer, and the job is asked again later. Citations stay job-scoped as in v2. Same model, same 15-job batches, same 196 jobs.

| Method | Accuracy | Macro-F1 | Flaky precision | Flaky recall | Citations verified |
|---|---|---|---|---|---|
| Always real | 0.653 | 0.395 | – | 0.000 | – |
| Keyword rules | 0.673 | 0.531 | 0.600 | 0.176 | – |
| Gemini, prompt v1 | 0.704 | 0.582 | 0.727 | 0.235 | 94.4% |
| Gemini, prompt v2 | 0.694 | 0.545 | 0.750 | 0.176 | **99.5%** |
| Gemini, prompt v3 | **0.750** | **0.655** | **0.880** | **0.324** | 97.4% |

Per repository, v3 macro-F1: pytorch/pytorch 0.797 (rules 0.696), vercel/next.js 0.518 (rules 0.370).

**Verdict: v3 clears both Gate 1 bars on dev, but dev is not the test.** It is 12.4 points of macro-F1 above the keyword rules (bar 10) and 97.4% of its citations are in the excerpt (bar 95%). When it says flaky it is right 22 times out of 25. But v2 and v3 were both written after reading dev mistakes, so the dev numbers are optimistic. Gate 1 is decided by the single held-out run.

What it still misses: 46 flaky jobs called real, 39 of them filed as "test-failure". They are flaky tests that fail like real ones (for example the next.js `create-next-app` shards), which one excerpt cannot tell apart. 3 real jobs were called flaky, all as "timeout".

## Held-out run: Gate 1 result (2026-11-28)

The single held-out run, with the prompt frozen as v3, the same model and 15-job batches. 75 jobs (26 flaky, 49 real) from 38 runs, never seen while v1 to v3 were written. All 75 answered in 5 requests.

| Method | Accuracy | Macro-F1 | Flaky precision | Flaky recall | Citations verified |
|---|---|---|---|---|---|
| Always real | 0.653 | 0.395 | – | 0.000 | – |
| Keyword rules | **0.747** | **0.659** | **0.818** | 0.346 | – |
| Gemini, prompt v3 | 0.733 | **0.659** | 0.714 | **0.385** | 97.3% |

Per repository, macro-F1 (Gemini vs rules): vercel/next.js 0.625 vs 0.499; pytorch/pytorch 0.650 vs 0.821. vscode has 3 jobs, node 1.

**Verdict: Gate 1 is not passed.** Gemini ties the keyword rules on macro-F1 (0.659 each); the gate asks for +10 points. Its citations still check out (97.3%), but that is not enough on its own. The +12.4 points on dev did not carry over: the keyword rules, which were never tuned, scored 0.531 on dev and 0.659 here, so part of the dev gap was the split, and part was v2 and v3 being written from dev mistakes.

**The sample is too small to call either way.** A bootstrap over the 38 held-out runs (5,000 resamples, whole runs drawn together) puts the Gemini-minus-rules macro-F1 difference between −0.16 and +0.16 (95% interval). The probability of a 10-point lead in that resampling is 0.10. So this run neither shows that Gemini adds value nor that it does not; it shows it has not earned its place yet. Even v3's dev lead was not clear-cut: on dev's 91 runs the same interval is −0.008 to +0.237. `npm run evaluate` now prints this interval for every Gemini version (`bootstrapDiff` in `src/eval/metrics.ts`, fixed seed).

What held-out shows about the mistakes:
- Gemini finds flakes the rules cannot see on next.js (flaky recall 0.400 vs 0.133), but on pytorch it misses ones the rules catch, for example a GitHub API rate limit it filed as "config-or-policy".
- It called 3 "Wait for preview tarball" jobs flaky ("timeout") that were real: the tarball was never published for that commit, so waiting again fails again.
- 4 next.js build jobs failed with the same `tracing-napi` command error and passed on re-run; Gemini called all four a build error. Like the `create-next-app` shards on dev, they only look flaky when seen together.

The held-out split is now spent: it will not be used to tune anything. Any further claim needs new data with a new held-out split.
