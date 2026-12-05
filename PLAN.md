# PLAN.md

Status as of 2026-12-03: **Gate 1 not passed on the second and last test; the AI step is dropped.** heldout2 (659 jobs, 424 runs): Gemini v3 macro-F1 0.496 vs keyword rules 0.472 (bar +10 points). Bootstrap 95% interval of the lead −0.027 to +0.053; flaky precision 0.913 vs 0.838; citations verified 86.2% (bar 95%). The first held-out run (2026-11-28) was a tie at 0.659. See `docs/GEMINI.md`. As fixed in `VALIDATION_PLAN.md`, there is no third test. The project narrows to the dataset, the log trimmer and the keyword baseline. Gate 3 (an AI MVP) will not be built.

## Phases
1. **Research**: done (2026-11-19). See `PRODUCT_RESEARCH.md`.
2. **Gate 0, data and terms**: a collector for re-run labelled jobs across public repos; log storage terms checked; free-tier limits recorded.
3. **Gate 1, AI versus baselines**: keyword rules and always-real versus Gemini on a held-out set. Reject or narrow if AI does not win.
4. **Gate 2, user validation**: waived. Demand is not validated and is never claimed.
5. **Gate 3, MVP**: CLI and GitHub Action; success criteria below.
6. **Publish**: each push follows `CLAUDE.md`.

## MVP success criteria (draft, to confirm after Gate 1)
- On the held-out set, the Gemini classifier meets the Gate 1 bar, and the result is reproducible from frozen data and a stored config.
- Every reported decision quotes log lines, and a deterministic check confirms they exist; a decision whose quote is not found is reported as "unsure".
- One failed job costs at most one free-tier request, usually less through batching and caching.
- Tests cover the label collector, the log trimmer, the baselines, the evidence check and the metrics.

## Next actions
- [x] Language: TypeScript, Node 22 (2026-11-20; same setup as rag-gate).
- [x] GitHub repo `CodeAvk/ci-triage` created by the owner (2026-11-19).
- [x] Check GitHub's terms for storing public Actions logs (2026-12-05): research use of public, non-personal information is allowed; there is no licence to republish logs off GitHub; logs are kept at most 90 days. The repo commits ids only (`PRODUCT_RESEARCH.md`).
- [x] Label collector over date windows and repos, with exclusion counts (2026-11-20): window splitting past the 1,000-run cap, request budget, clean stop; first sample 273 labelled jobs.
- [x] Add a fifth repository and a longer window (2026-11-30): python/cpython and runs to 2026-11-27, used as heldout2. Whole-repository hold-out was not done; heldout2 was split by time instead.
- [x] CI on every push: typecheck, tests, audit (2026-11-21).
- [x] Log trimmer: cut a job log to the failing window deterministically (2026-11-21). Cause kept in 11 of 12 reviewed logs; the 12th has none.
- [x] Frozen excerpts for all 273 labelled jobs; split by run (2026-11-23).
- [x] Keyword baseline and metrics on the dev set (2026-11-23): always-real macro-F1 0.394, keyword rules 0.529 (flaky recall 0.174).
- [x] Gemini classifier with evidence check, dev set (2026-11-24): prompt v1 macro-F1 0.582 vs rules 0.531; not enough yet.
- [x] Prompt v2 on dev (2026-11-26): citations verified 99.5%, but macro-F1 0.545; label contradicts category on 16 jobs.
- [x] Prompt v3 on dev (2026-11-27): macro-F1 0.655 (+12.4 over rules), flaky precision 0.880, citations 97.4%. Prompt frozen.
- [ ] Later, dev only: batch size and gemini-3.5-flash-lite.
- [x] Single held-out run (2026-11-28): Gemini v3 0.659 = keyword rules 0.659; Gate 1 not passed. Held-out split spent.
- [x] Owner decision (2026-11-29): one more test on new data. heldout2 split and its rules fixed before collecting (`VALIDATION_PLAN.md`); first-round runs frozen in `eval/round1-runs.txt`.
- [x] `npm run status` (2026-11-30): checks heldout2 against the fixed minimums from label counts only.
- [x] Collect heldout2: at least 300 jobs, 100 runs, 60 per label, from 2026-11-19 onward, 5 repos. Frozen 2026-12-01 in `eval/heldout2-jobs.txt`: 659 jobs, 424 runs, 428 flaky, 231 real (`docs/DATA.md`).
- [x] Gate 1 conditions as code (2026-12-02): `src/eval/gate.ts`; evaluate prints the verdict once Gemini has answered every job of the split. Checked against the first held-out result (not passed).
- [x] Score heldout2 once (2026-12-03): Gemini 0.496 vs rules 0.472, citations 86.2%; Gate 1 not passed. AI step dropped; no third test.
- [x] Narrow the repo to what remains (2026-12-04): README leads with the question and the negative result; collector, trimmer and keyword baseline are the product path; the Gemini code stays only as the reproducible record, and `classify` refuses the spent held-out splits.
