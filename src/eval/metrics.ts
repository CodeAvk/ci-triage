/**
 * The dev / held-out split and the scores used for Gate 1.
 *
 * Split: by run, never by job, because one run can give a dozen labels and jobs of the same run are
 * not independent. A run goes to held-out when the first byte of sha256("<repo>#<runId>") is
 * divisible by 3 (about a third), so the split is fixed, reproducible and blind to the labels.
 *
 * That rule applies only to the runs of the first collection, listed in eval/round1-runs.txt. The
 * first held-out split was spent on 2026-11-28 (docs/GEMINI.md). Every run collected after that
 * is in "heldout2": a new held-out split for one more test of the frozen prompt, never for tuning.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { Label } from "../baseline/rules.js";

export type Split = "dev" | "heldout" | "heldout2";
export const SPLITS: readonly Split[] = ["dev", "heldout", "heldout2"];

export const ROUND1_FILE = "eval/round1-runs.txt";

/** The "repo#runId" keys of the first collection; empty if the file is missing. */
export function loadRound1(file = ROUND1_FILE): Set<string> {
  if (!existsSync(file)) return new Set();
  return new Set(readFileSync(file, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")));
}

let round1: Set<string> | undefined;

export function splitOf(repo: string, runId: number, firstRound: Set<string> = (round1 ??= loadRound1())): Split {
  if (!firstRound.has(`${repo}#${runId}`)) return "heldout2";
  const byte = createHash("sha256").update(`${repo}#${runId}`).digest()[0]!;
  return byte % 3 === 0 ? "heldout" : "dev";
}

/**
 * The heldout2 jobs, frozen before scoring: "repo#runId#jobId", one per line. Without the list,
 * heldout2 would grow with every later collection; with it, the scored set cannot change.
 */
export const HELDOUT2_FILE = "eval/heldout2-jobs.txt";

export const jobKey = (j: { repo: string; runId: number; jobId: number }) => `${j.repo}#${j.runId}#${j.jobId}`;

/** The frozen heldout2 job keys, or null when the list has not been written yet. */
export function loadHeldout2(file = HELDOUT2_FILE): Set<string> | null {
  if (!existsSync(file)) return null;
  return new Set(readFileSync(file, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")));
}

/** The jobs of one split; heldout2 is limited to the frozen list once it exists. */
export function jobsInSplit<J extends { repo: string; runId: number; jobId: number }>(
  jobs: J[], split: Split, frozen: Set<string> | null = loadHeldout2(), firstRound?: Set<string>,
): J[] {
  return jobs.filter((j) => splitOf(j.repo, j.runId, firstRound) === split && (split !== "heldout2" || !frozen || frozen.has(jobKey(j))));
}

/**
 * Held-out splits already scored, with the date. Gate 1 is decided (not passed, 2026-12-03), so no
 * new model answers may be gathered on them: that would only be tuning against the test. Scoring the
 * cached answers again (npm run evaluate) stays allowed, to reproduce the published numbers.
 */
export const SPENT_SPLITS: Readonly<Record<Exclude<Split, "dev">, string>> = { heldout: "2026-11-28", heldout2: "2026-12-03" };

/** Parse --split; any held-out split needs --heldout-once, because it is scored once. */
export function parseSplit(argv: string[], value: string | undefined): Split {
  const split = (value ?? "dev") as Split;
  if (!SPLITS.includes(split)) throw new Error(`--split must be one of ${SPLITS.join(", ")}: ${split}`);
  if (split !== "dev" && !argv.includes("--heldout-once")) {
    throw new Error(`the ${split} split is used once, for Gate 1; add --heldout-once to confirm`);
  }
  return split;
}

export interface ClassScores {
  precision: number;
  recall: number;
  f1: number;
  support: number; // how many have this true label
}

export interface Scores {
  n: number;
  accuracy: number;
  macroF1: number;
  flaky: ClassScores;
  real: ClassScores;
  confusion: Record<`${Label}->${Label}`, number>; // true -> predicted
}

const ratio = (a: number, b: number) => (b === 0 ? 0 : a / b);

function classScores(pairs: [Label, Label][], cls: Label): ClassScores {
  const tp = pairs.filter(([t, p]) => t === cls && p === cls).length;
  const predicted = pairs.filter(([, p]) => p === cls).length;
  const support = pairs.filter(([t]) => t === cls).length;
  const precision = ratio(tp, predicted);
  const recall = ratio(tp, support);
  return { precision, recall, f1: ratio(2 * precision * recall, precision + recall), support };
}

/** Scores for (true label, predicted label) pairs. */
export function score(pairs: [Label, Label][]): Scores {
  const flaky = classScores(pairs, "flaky");
  const real = classScores(pairs, "real");
  const confusion = { "flaky->flaky": 0, "flaky->real": 0, "real->flaky": 0, "real->real": 0 };
  for (const [t, p] of pairs) confusion[`${t}->${p}`]++;
  return {
    n: pairs.length,
    accuracy: ratio(pairs.filter(([t, p]) => t === p).length, pairs.length),
    macroF1: (flaky.f1 + real.f1) / 2,
    flaky, real, confusion,
  };
}

/**
 * Paired bootstrap of the macro-F1 difference (b minus a) between two methods on the same jobs.
 * Whole groups (runs) are resampled together, because jobs of one run share a commit and a cause.
 * Returns the 2.5% and 97.5% quantiles and the share of resamples where b leads by at least `margin`.
 * A fixed seed keeps the numbers in the docs reproducible.
 */
export function bootstrapDiff(
  a: [Label, Label][], b: [Label, Label][], groups: number[][], resamples = 5000, margin = 0.1, seed = 42,
): { low: number; high: number; atLeastMargin: number } {
  let s = seed;
  const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const diffs: number[] = [];
  for (let r = 0; r < resamples; r++) {
    const idx = Array.from({ length: groups.length }, () => groups[Math.floor(rnd() * groups.length)]!).flat();
    diffs.push(score(idx.map((i) => b[i]!)).macroF1 - score(idx.map((i) => a[i]!)).macroF1);
  }
  diffs.sort((x, y) => x - y);
  const q = (p: number) => diffs[Math.min(diffs.length - 1, Math.floor(p * diffs.length))]!;
  return { low: q(0.025), high: q(0.975), atLeastMargin: diffs.filter((d) => d >= margin).length / diffs.length };
}
