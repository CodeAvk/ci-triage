# CI Triage

[![ci](https://github.com/CodeAvk/ci-triage/actions/workflows/ci.yml/badge.svg)](https://github.com/CodeAvk/ci-triage/actions/workflows/ci.yml)

Can a free-tier LLM tell a **flaky** GitHub Actions failure (a re-run passes) from a **real** one better than keyword rules, while quoting log lines that really exist? This repo measured it, with labels taken from GitHub re-runs on public repositories and the pass bar fixed before each test. **The answer was no:** on new data Gemini's gain was 0 to 8 points of macro-F1, short of the 10 it had to show.

What the repo contains:
- **Label collector:** finds failed jobs that were re-run on the same commit and labels them flaky or real, counting what it excludes.
- **Log trimmer:** cuts a job log down to the lines that explain the failure, deterministically, inside a character budget.
- **Keyword baseline and metrics:** known flaky signatures, macro-F1, flaky precision, and a bootstrap over runs.
- **The Gemini experiment:** prompts v1 to v3 with checked citations, kept as the reproducible record of the negative result. It is not part of the product.

> **Status: Gate 1 not passed; the AI step is dropped.** The second and last held-out test (heldout2, 659 jobs from 424 runs, rules fixed in advance) gave Gemini (prompt v3) macro-F1 0.496 against the keyword rules' 0.472. The gate needs a 10-point lead, and the 95% bootstrap interval of the lead is −0.027 to +0.053. Gemini was more precise when calling a job flaky (0.913 vs 0.838), but only 86.2% of its citations were verified (bar 95%). The first held-out run was a tie (0.659 each). Details in [docs/GEMINI.md](docs/GEMINI.md). What remains is the dataset, the log trimmer, the keyword baseline and this measured negative result. This is a portfolio project; demand has not been validated.

## Collect labelled jobs

Needs Node 22 and a GitHub token in `GITHUB_TOKEN` (read access to public repositories is enough).

```
npm install
npm test
npm run collect -- --repos vercel/next.js,pytorch/pytorch --since 2026-11-16 --until 2026-11-18 --max-requests 1500
```

It writes `data/labels/<owner>__<repo>.jsonl` (one labelled failed job per line), a `.runs` file of processed runs so a repeated command skips them, and `summary.json` with what was excluded and why. How labels are made and the first results: [docs/DATA.md](docs/DATA.md).

## Trim a job log

```
npm run trim -- path/to/job.log [--budget 6000]
```

Prints the lines that explain the failure, with their original line numbers, inside a character budget. How it chooses and a review on 12 real logs: [docs/TRIM.md](docs/TRIM.md).

## Score the baselines

```
npm run excerpts                      # download, trim and freeze the log of every labelled job
npm run evaluate -- --split dev       # always-real and keyword-rule baselines, overall and per repo
```

On the dev split the keyword rules reach macro-F1 0.529 and catch only 17% of flaky failures: [docs/BASELINE.md](docs/BASELINE.md).

## The Gemini experiment (archived)

```
npm run classify -- --split dev       # needs GEMINI_API_KEY; batches jobs, capped at 15 requests a day; --prompt v1|v2|v3
npm run evaluate -- --split dev       # now includes Gemini, scored on the same jobs as the baselines
npm run evaluate -- --split heldout2 --heldout-once   # reproduces the final Gate 1 result from cached answers
```

Each decision cites log lines, and a citation not found in the excerpt makes the decision "unsure". Both held-out splits are spent, so `classify` refuses them; `evaluate` still re-scores the cached answers. Every result and what went wrong: [docs/GEMINI.md](docs/GEMINI.md).

## Second held-out test (heldout2)

The first held-out run was a tie, so one more test runs on runs collected after the first window, under rules fixed in advance ([VALIDATION_PLAN.md](VALIDATION_PLAN.md)). Every run not in `eval/round1-runs.txt` is in heldout2.

```
npm run status                        # label counts per split, and what heldout2 still needs before it may be scored
npm run status -- --freeze            # once the minimums are met: write eval/heldout2-jobs.txt (once only)
```

`status` reads only labels and which excerpts exist, never model answers.

heldout2 was frozen on 2026-12-01 at 659 jobs from 424 runs (428 flaky, 231 real), listed by id in `eval/heldout2-jobs.txt`. Classify and evaluate use exactly these jobs, so a later collection cannot change the scored set. It was scored once on 2026-12-03: not passed (see the status above).

The pass conditions are written as code in `src/eval/gate.ts`, before the result is known. Once Gemini has answered every heldout2 job, `npm run evaluate -- --split heldout2 --heldout-once` prints each condition as pass or fail and one verdict. On a partly answered split it prints no verdict.

## Documents

- [PRODUCT_RESEARCH.md](PRODUCT_RESEARCH.md): the idea, how labels are obtained, prior research, competitors, the free-tier terms and risks
- [VALIDATION_PLAN.md](VALIDATION_PLAN.md): the gates to pass before building
- [PLAN.md](PLAN.md): phases, draft success criteria and next actions
- [docs/DATA.md](docs/DATA.md): how failed jobs are labelled, and the first collection
- [docs/TRIM.md](docs/TRIM.md): the log trimmer and what a review of 12 logs showed
- [docs/BASELINE.md](docs/BASELINE.md): the non-AI baselines and the bar the AI must clear
- [docs/GEMINI.md](docs/GEMINI.md): the Gemini classifier, the measured free tier, and every dev and held-out result
