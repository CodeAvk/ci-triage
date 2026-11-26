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

## Next

Prompt v3: ask for the category first and derive the label from it deterministically, so the two cannot disagree; keep the job-scoped citations. Then the batch-size comparison and `gemini-3.5-flash-lite`. The held-out split is scored once, at the end.
