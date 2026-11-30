/**
 * Is heldout2 big enough to score? Checks the minimums fixed in VALIDATION_PLAN.md on 2026-11-29.
 *
 * Usage: npm run status -- [--labels data/labels] [--excerpts data/excerpts]
 *
 * Reads only labels and which jobs have a frozen excerpt; never model answers, so looking at it
 * cannot leak anything about the result. A job counts toward the minimums only once its excerpt
 * exists, because a job whose log expired before it was fetched cannot be scored.
 */
import { existsSync } from "node:fs";
import type { Label } from "../baseline/rules.js";
import { excerptFile, readLabels } from "../collect/excerpts.js";
import type { LabelledJob } from "../collect/labels.js";
import { SPLITS, splitOf, type Split } from "./metrics.js";

/** Fixed before collecting (VALIDATION_PLAN.md, "Second and last test"). */
export const HELDOUT2_MIN = { jobs: 300, runs: 100, perLabel: 60 } as const;

export interface Counts {
  jobs: number;
  runs: number;
  flaky: number;
  real: number;
}

export interface SplitStatus {
  labelled: Counts; // every labelled job
  scorable: Counts; // labelled jobs with a frozen excerpt
  byRepo: Record<string, Counts>; // scorable jobs per repository
}

function count(jobs: LabelledJob[]): Counts {
  const n = (l: Label) => jobs.filter((j) => j.label === l).length;
  return { jobs: jobs.length, runs: new Set(jobs.map((j) => `${j.repo}#${j.runId}`)).size, flaky: n("flaky"), real: n("real") };
}

export function splitStatus(
  labels: LabelledJob[], hasExcerpt: (j: LabelledJob) => boolean, splitOfJob: (j: LabelledJob) => Split = (j) => splitOf(j.repo, j.runId),
): Record<Split, SplitStatus> {
  const out = {} as Record<Split, SplitStatus>;
  for (const split of SPLITS) {
    const inSplit = labels.filter((j) => splitOfJob(j) === split);
    const scorable = inSplit.filter(hasExcerpt);
    const byRepo: Record<string, Counts> = {};
    for (const repo of [...new Set(scorable.map((j) => j.repo))].sort()) byRepo[repo] = count(scorable.filter((j) => j.repo === repo));
    out[split] = { labelled: count(inSplit), scorable: count(scorable), byRepo };
  }
  return out;
}

/** The minimums heldout2 still misses; empty when it may be scored. */
export function missing(c: Counts, min = HELDOUT2_MIN): string[] {
  const out: string[] = [];
  if (c.jobs < min.jobs) out.push(`${min.jobs - c.jobs} more jobs (${c.jobs} of ${min.jobs})`);
  if (c.runs < min.runs) out.push(`${min.runs - c.runs} more runs (${c.runs} of ${min.runs})`);
  if (c.flaky < min.perLabel) out.push(`${min.perLabel - c.flaky} more flaky (${c.flaky} of ${min.perLabel})`);
  if (c.real < min.perLabel) out.push(`${min.perLabel - c.real} more real (${c.real} of ${min.perLabel})`);
  return out;
}

const fmt = (c: Counts) => `${String(c.jobs).padStart(4)} jobs ${String(c.runs).padStart(4)} runs ${String(c.flaky).padStart(4)} flaky ${String(c.real).padStart(4)} real`;

if (/eval[\\/]status\.ts$/.test(process.argv[1] ?? "")) {
  const argv = process.argv.slice(2);
  const get = (flag: string) => { const i = argv.indexOf(flag); return i === -1 ? undefined : argv[i + 1]; };
  const labelsDir = get("--labels") ?? "data/labels";
  const excerptsDir = get("--excerpts") ?? "data/excerpts";
  const status = splitStatus(readLabels(labelsDir), (j) => existsSync(excerptFile(excerptsDir, j)));
  for (const split of SPLITS) {
    const s = status[split];
    console.log(`${split.padEnd(9)} labelled ${fmt(s.labelled)}   with excerpt ${fmt(s.scorable)}`);
    if (split === "heldout2") for (const [repo, c] of Object.entries(s.byRepo)) console.log(`  ${repo.padEnd(20)} ${fmt(c)}`);
  }
  const gap = missing(status.heldout2.scorable);
  const fetch = status.heldout2.labelled.jobs - status.heldout2.scorable.jobs;
  console.log(gap.length === 0
    ? "\nheldout2 meets the minimums: it may be scored once (npm run classify / evaluate -- --split heldout2 --heldout-once)."
    : `\nheldout2 is not ready: needs ${gap.join(", ")}.${fetch ? ` ${fetch} labelled jobs still need their excerpt (npm run excerpts).` : ""}`);
}
