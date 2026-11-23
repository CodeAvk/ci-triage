# Baselines (Gate 1, dev split)

Gate 1 asks whether a Gemini classifier beats simple non-AI baselines at telling flaky failures from real ones. This page records the baselines on the dev split, before any AI is built.

## Data

- `npm run excerpts` downloaded the log of each of the 273 labelled jobs (`docs/DATA.md`), trimmed it (`docs/TRIM.md`, budget 6,000 characters) and froze the excerpt in the git-ignored `data/excerpts/`. Full logs are not kept. All 273 logs were still available (546 requests, 2026-11-23).
- Split by run, never by job: a run is held out when the first byte of sha256("repo#runId") is divisible by 3. Dev: 198 jobs (69 flaky, 129 real) from 91 runs. Held-out: 75 jobs, untouched; `npm run evaluate` refuses it without `--heldout-once`.

## Baselines

1. **Always "real".**
2. **Keyword rules** (`src/baseline/rules.ts`): flaky if the excerpt matches a network, upstream service, download, runner or timeout signature, or if the log stops without an error marker; otherwise real. Written from common CI failure messages and the categories of the flaky-builds study before any score was computed, and scored here exactly as written.

## Results on dev (2026-11-23)

| Baseline | Jobs | Accuracy | Macro-F1 | Flaky precision | Flaky recall | Real precision | Real recall |
|---|---|---|---|---|---|---|---|
| Always real | 198 | 0.652 | 0.394 | – | 0.000 | 0.652 | 1.000 |
| Keyword rules | 198 | 0.672 | **0.529** | 0.600 | 0.174 | 0.680 | 0.938 |

Keyword rules per repository (dev):

| Repository | Jobs | Accuracy | Macro-F1 | Flaky precision | Flaky recall |
|---|---|---|---|---|---|
| pytorch/pytorch | 104 | 0.904 | 0.696 | 0.667 | 0.333 |
| vercel/next.js | 88 | 0.420 | 0.370 | 0.500 | 0.118 |
| microsoft/vscode | 3 | 0.667 | 0.400 | 1.000 | 0.667 |
| nodejs/node | 3 | 0.000 | 0.000 | 0.000 | 0.000 |

`npm run evaluate -- --split dev --show-errors 40` lists the mistakes.

## What the mistakes show

- **Most misses are flaky tests.** Of the 65 mistakes, most are next.js test shards (`test prod (1/10)`, `test turbopack production (5/7)`, ...) that failed on an ordinary test assertion and passed on re-run. The log shows a failing test, not a network error, so no keyword can tell it from a real failure. Flaky tests were 65% of flaky failures in the flaky-builds study. This is the case an AI classifier has to win.
- **Two false alarms are rule bugs:** the download rule fired on a `##[warning]` line ("Failed to download action ...") and on a long line of script output. Ignoring warning lines would fix the first. The rules are kept exactly as first written for this record; any change will be made on dev only, recorded here, and never after the held-out run.
- **pytorch is easy for "always real"** (88.5% of its dev jobs are real), so overall accuracy flatters any classifier. Macro-F1 and per-repository scores are the numbers to watch.
- vscode and node have 3 dev jobs each: too few to say anything per repository.

## The bar for Gate 1

On the held-out split, the Gemini classifier passes if its macro-F1 beats the keyword rules' held-out macro-F1 by at least 10 points, its flaky precision is no lower than the rules', and at least 95% of its quoted log lines are found in the log. On dev the rules reach 0.529, so the AI needs about 0.63 or more.
