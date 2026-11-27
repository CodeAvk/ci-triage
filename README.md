# CI Triage

[![ci](https://github.com/CodeAvk/ci-triage/actions/workflows/ci.yml/badge.svg)](https://github.com/CodeAvk/ci-triage/actions/workflows/ci.yml)

A planned tool that reads a failed GitHub Actions job, decides whether the failure is **flaky** (a re-run would pass) or **real**, and quotes the log lines that support the decision, checked to exist. It is measured against simple non-AI baselines on public jobs labelled by GitHub re-runs, and the AI step is kept only if it wins.

> **Status: Gate 1 (in progress).** On the dev split, Gemini with prompt v3 beats the keyword rules by 12.4 points of macro-F1 (0.655 vs 0.531), with 97.4% of its cited log lines verified. The prompt was tuned on dev, so the gate is decided by one held-out run, not yet done. This is a portfolio project; demand has not been validated.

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

## Classify with Gemini

```
npm run classify -- --split dev       # needs GEMINI_API_KEY; batches jobs, capped at 15 requests a day; --prompt v1|v2|v3
npm run evaluate -- --split dev       # now includes Gemini, scored on the same jobs as the baselines
```

Each decision cites log lines, and a citation not found in the excerpt makes the decision "unsure". First result and what went wrong: [docs/GEMINI.md](docs/GEMINI.md).

## Documents

- [PRODUCT_RESEARCH.md](PRODUCT_RESEARCH.md): the idea, how labels are obtained, prior research, competitors, the free-tier terms and risks
- [VALIDATION_PLAN.md](VALIDATION_PLAN.md): the gates to pass before building
- [PLAN.md](PLAN.md): phases, draft success criteria and next actions
- [docs/DATA.md](docs/DATA.md): how failed jobs are labelled, and the first collection
- [docs/TRIM.md](docs/TRIM.md): the log trimmer and what a review of 12 logs showed
- [docs/BASELINE.md](docs/BASELINE.md): the non-AI baselines and the bar the AI must clear
- [docs/GEMINI.md](docs/GEMINI.md): the Gemini classifier, the measured free tier, and the first dev result
