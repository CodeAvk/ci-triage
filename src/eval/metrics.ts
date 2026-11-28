/**
 * The dev / held-out split and the scores used for Gate 1.
 *
 * Split: by run, never by job, because one run can give a dozen labels and jobs of the same run are
 * not independent. A run goes to held-out when the first byte of sha256("<repo>#<runId>") is
 * divisible by 3 (about a third), so the split is fixed, reproducible and blind to the labels.
 */
import { createHash } from "node:crypto";
import type { Label } from "../baseline/rules.js";

export type Split = "dev" | "heldout";

export function splitOf(repo: string, runId: number): Split {
  const byte = createHash("sha256").update(`${repo}#${runId}`).digest()[0]!;
  return byte % 3 === 0 ? "heldout" : "dev";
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
