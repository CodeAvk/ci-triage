# PLAN.md

Status as of 2026-11-26: Gate 1 in progress. On dev, Gemini prompt v1 reaches macro-F1 0.582 and v2 0.545, against the keyword rules' 0.531; the bar is +10 points. v2's job-scoped citations lifted verified evidence to 99.5% (bar 95%), but its labels contradict its own categories on 16 jobs. See `docs/GEMINI.md`. Next: prompt v3, label derived from the category.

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
- [ ] Check GitHub's terms for storing public Actions logs.
- [x] Label collector over date windows and repos, with exclusion counts (2026-11-20): window splitting past the 1,000-run cap, request budget, clean stop; first sample 273 labelled jobs.
- [ ] Add a fifth repository and a longer window, holding out whole repositories for evaluation.
- [x] CI on every push: typecheck, tests, audit (2026-11-21).
- [x] Log trimmer: cut a job log to the failing window deterministically (2026-11-21). Cause kept in 11 of 12 reviewed logs; the 12th has none.
- [x] Frozen excerpts for all 273 labelled jobs; split by run (2026-11-23).
- [x] Keyword baseline and metrics on the dev set (2026-11-23): always-real macro-F1 0.394, keyword rules 0.529 (flaky recall 0.174).
- [x] Gemini classifier with evidence check, dev set (2026-11-24): prompt v1 macro-F1 0.582 vs rules 0.531; not enough yet.
- [x] Prompt v2 on dev (2026-11-26): citations verified 99.5%, but macro-F1 0.545; label contradicts category on 16 jobs.
- [ ] Prompt v3 on dev: category first, label derived from it; then batch size and gemini-3.5-flash-lite.
- [ ] Single held-out run (Gate 1).
