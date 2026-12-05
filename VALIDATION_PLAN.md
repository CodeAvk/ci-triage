# VALIDATION_PLAN.md

Rule: do not build the product until the gates it depends on pass. Results are logged below, including failures.

## Gate 0: data, access and terms
Pass when all hold:
- A collector gathers labelled failed jobs from public repositories: **flaky** = failed on one attempt and passed on the next with the same commit; **real** = failed and failed again on re-run with the same commit. Approval waits, cancellations, skipped jobs and summary jobs that only report other jobs are excluded, and the exclusions are counted.
- At least 150 labelled jobs, with at least 40 of each class, from at least 5 repositories.
- GitHub's terms for storing public Actions logs are read and recorded, and the repo stores only what they allow (by default: run and job ids, labels and short excerpts).
- The Gemini model chosen for the free tier works from a script, and its live limits are recorded.

## Gate 1: does AI beat the baselines? (decided before looking at results)
Split by repository and time into a **dev set** (for tuning) and a **held-out set** (run once, at least 60 jobs).

Compare on the held-out set:
1. always "real";
2. deterministic keyword rules for known flaky signatures;
3. Gemini over a deterministically trimmed excerpt of the log, asked for a label, a category and the supporting log lines.

Metrics: macro-F1 over the two labels, precision on "flaky" (calling a real bug flaky is the costly mistake, because it gets re-run and ignored), and the share of AI decisions whose quoted lines really appear in the log.

Pass when Gemini beats the keyword rules by at least 10 points of macro-F1, has flaky precision no lower than the rules, and at least 95% of its quoted lines are found in the log. Labels come from re-runs, never from the model under test.

If it does not pass: report it here, then either ship the dataset and the deterministic extractor without the AI step, or reject the idea. Do not hide the result.

### Second and last test: heldout2 (fixed 2026-11-29, before any new data was collected)

The first held-out run (2026-11-28) was a tie and too small to decide (see the log). The owner chose one more test on new data. Fixed in advance:

- **Data.** Every run not listed in `eval/round1-runs.txt` (the 129 runs of the first collection) is in `heldout2`. New runs come from days after the first window (2026-11-19 onward), from vercel/next.js, pytorch/pytorch, microsoft/vscode, nodejs/node and python/cpython, labelled and trimmed by the unchanged collector and trimmer.
- **Size.** Collect until heldout2 has at least 300 jobs from at least 100 runs, with at least 60 of each label, or until the window runs out. Only label counts are looked at before scoring, never model answers.
- **Frozen.** Prompt v3, `gemini-2.5-flash-lite`, 15 jobs per request, the trimmer and the keyword rules as of commit e2fa3c5. No change to any of them until heldout2 is scored.
- **Scored once**, with `--split heldout2 --heldout-once`, for all methods on the same jobs. The four pass conditions below are coded in `src/eval/gate.ts` (2026-12-02, before scoring), and evaluate prints the verdict.
- **Pass** when, against the keyword rules: macro-F1 is at least 10 points higher, flaky precision is no lower, at least 95% of quoted lines are found, and the lower end of the 95% bootstrap interval over runs for the macro-F1 difference is above 0. (On the first held-out run Gemini also missed the flaky-precision condition: 0.714 vs 0.818.)
- **If it does not pass**, the AI step is dropped and the project ships as the dataset, the trimmer and the keyword baseline. There is no third test.

## Gate 2: user validation
**Waived by the owner, as for the earlier portfolio projects.** Demand is **not validated**, and nothing in the README, docs, commits or profile text may claim demand, users or validation.

## Gate 3: narrow MVP
After Gates 0 and 1. A CLI (and a GitHub Action) that takes a failed job, trims the log, classifies it, quotes and verifies its evidence lines, and writes a short report to the job summary; plus the evaluation that keeps it honest in CI. Measurable success criteria are fixed in `PLAN.md` before building.

## Log
| Date | Gate | Result |
|---|---|---|
| 2026-11-19 | Research | Started. Re-run labels exist but are rare (~1.3% of 8,000 runs in 8 repos); approval waits and summary jobs must be excluded; logs are fetchable. Copilot already explains failed jobs. Free-tier text limits unpublished. See `PRODUCT_RESEARCH.md`. |
| 2026-11-20 | Gate 0 | Collector built (TypeScript). First partial sample: 273 labelled jobs (95 flaky, 178 real) from 129 runs in 4 repos. Size and class minimums met; repos 4 of 5; label mix differs strongly by repo, so splits must be by repo or run. Log terms and Gemini limits still open. See `docs/DATA.md`. |
| 2026-11-21 | Gate 0 | Log trimmer reviewed on 12 real logs: cause kept in 11 (the 12th log has no cause, cut off). Found identical compile-error text labelled flaky in 2 jobs and real in 1, so labels from re-runs cap achievable accuracy. See `docs/TRIM.md`. |
| 2026-11-23 | Gate 1 | Baselines on dev (198 jobs, 69 flaky): always real macro-F1 0.394; keyword rules 0.529 (flaky precision 0.600, recall 0.174). Most misses are flaky tests that look like real failures. Held-out (75 jobs) untouched. See `docs/BASELINE.md`. |
| 2026-11-24 | Gate 1 | Gemini 2.5 Flash-Lite, prompt v1, dev (196 jobs): macro-F1 0.582 vs keyword rules 0.531 (+5.1, bar +10); flaky precision 0.727 vs 0.600; citations verified 94.4% (bar 95%), all failures cited lines of other jobs in the batch. Not passing yet; held-out untouched. Free tier measured: 10 requests per minute. See `docs/GEMINI.md`. |
| 2026-11-26 | Gate 1 | Prompt v2 on dev (196 jobs): job-scoped citations raised verified evidence to 99.5% (bar met), but macro-F1 fell to 0.545 (v1 0.582, rules 0.531): pytorch 0.868, next.js 0.295 (no job called flaky). In 16 answers the label contradicts the model's own flaky-type category, 15 of them truly flaky. v2 was written from dev mistakes, so dev is optimistic. Not passing; held-out untouched. See `docs/GEMINI.md`. |
| 2026-11-27 | Gate 1 | Prompt v3 on dev (196 jobs): the model names a category and the label follows from a fixed table. Macro-F1 0.655 vs keyword rules 0.531 (+12.4, bar +10); flaky precision 0.880, recall 0.324; citations verified 97.4% (bar 95%). Both bars met on dev, but dev was used to write v2 and v3; prompt frozen, held-out run next decides the gate. See `docs/GEMINI.md`. |
| 2026-11-28 | Gate 1 | **Not passed.** Held-out run (75 jobs, 38 runs), prompt v3 frozen: Gemini macro-F1 0.659, keyword rules 0.659, always real 0.395 (bar +10 over rules). Citations verified 97.3%. Bootstrap over runs: 95% interval of the difference −0.16 to +0.16, so the sample is too small to show a gain or rule one out. Held-out split spent. See `docs/GEMINI.md`. |
| 2026-12-01 | Gate 1 | heldout2 collected (runs of 2026-11-19 to 11-27) and frozen before scoring: 659 scorable jobs from 424 runs, 428 flaky and 231 real, in 5 repos; all minimums met. 5 more labelled jobs had their logs deleted before fetching and are left out. The job ids are committed in `eval/heldout2-jobs.txt`, and classify and evaluate use exactly that list. Gemini answers are being gathered within the free daily cap; nothing scored yet. See `docs/DATA.md`. |
| 2026-12-03 | Gate 1 | **Not passed: second and last test. The AI step is dropped.** heldout2 was scored once (659 jobs, 424 runs; prompt v3, frozen setup). Gemini macro-F1 0.496 vs keyword rules 0.472 vs always real 0.260; lead +0.024 (bar +0.10), bootstrap 95% interval −0.027 to +0.053 (bar: lower end above 0). Flaky precision 0.913 vs 0.838 (pass). Citations verified 86.2% (bar 95%), mostly from the model writing `J1-L1790: <text>` instead of `J1-L1790`. A lenient re-check after the result still fails: lead +0.080, citations 94.8%. No third test. See `docs/GEMINI.md`. |
| 2026-12-05 | Gate 0 | **Closed.** GitHub's terms read on GitHub's own pages: research use of public, non-personal information is allowed (Acceptable Use Policies §7); other users get no licence to republish content off GitHub (Terms D.5); logs are kept at most 90 days in public repositories. The repo commits run and job ids only, and logs, excerpts and labels stay local. The other Gate 0 items were met earlier: 5 repositories with python/cpython (2026-11-30), and Gemini limits measured at 10 requests per minute (2026-11-24). See `PRODUCT_RESEARCH.md`. |
