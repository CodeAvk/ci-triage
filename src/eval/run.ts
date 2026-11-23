/**
 * Score the baselines on the frozen excerpts.
 *
 * Usage: npm run evaluate -- [--split dev] [--excerpts data/excerpts] [--show-errors 10]
 *        npm run evaluate -- --split heldout --heldout-once   (Gate 1: run once, then never tune again)
 *
 * Prints overall and per-repository scores for "always real" and the keyword rules, and writes the
 * report to data/eval/<split>-baselines.json.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { alwaysReal, classifyByRules, type Decision, type Label } from "../baseline/rules.js";
import { readExcerpts, type JobExcerpt } from "../collect/excerpts.js";
import { score, splitOf, type Scores, type Split } from "./metrics.js";

export interface EvalArgs {
  split: Split;
  excerpts: string;
  showErrors: number;
}

export function parseEvalArgs(argv: string[]): EvalArgs {
  const get = (flag: string) => { const i = argv.indexOf(flag); return i === -1 ? undefined : argv[i + 1]; };
  const split = (get("--split") ?? "dev") as Split;
  if (split !== "dev" && split !== "heldout") throw new Error(`--split must be dev or heldout: ${split}`);
  if (split === "heldout" && !argv.includes("--heldout-once")) {
    throw new Error("the held-out split is scored once, for Gate 1; add --heldout-once to confirm");
  }
  const showErrors = Number(get("--show-errors") ?? "0");
  return { split, excerpts: get("--excerpts") ?? "data/excerpts", showErrors };
}

export const BASELINES: Record<string, (e: JobExcerpt) => Decision> = {
  "always real": () => alwaysReal(),
  "keyword rules": (e) => classifyByRules(e.excerpt),
};

export interface BaselineResult {
  overall: Scores;
  byRepo: Record<string, Scores>;
  decisions: { repo: string; jobId: number; jobName: string; label: Label; predicted: Label; rule: string | null; evidence: string | null }[];
}

export function evaluate(jobs: JobExcerpt[], classify: (e: JobExcerpt) => Decision): BaselineResult {
  const decisions = jobs.map((j) => {
    const d = classify(j);
    return { repo: j.repo, jobId: j.jobId, jobName: j.jobName, label: j.label, predicted: d.label, rule: d.rule, evidence: d.evidence ? `L${d.evidence.n}: ${d.evidence.text}` : null };
  });
  const byRepo: Record<string, Scores> = {};
  for (const repo of [...new Set(jobs.map((j) => j.repo))].sort()) {
    byRepo[repo] = score(decisions.filter((d) => d.repo === repo).map((d) => [d.label, d.predicted]));
  }
  return { overall: score(decisions.map((d) => [d.label, d.predicted])), byRepo, decisions };
}

const f = (x: number) => x.toFixed(3);

export function formatScores(name: string, s: Scores): string {
  return `${name.padEnd(28)} n ${String(s.n).padStart(3)}  acc ${f(s.accuracy)}  macro-F1 ${f(s.macroF1)}  ` +
    `flaky P ${f(s.flaky.precision)} R ${f(s.flaky.recall)}  real P ${f(s.real.precision)} R ${f(s.real.recall)}`;
}

if (/eval[\\/]run\.ts$/.test(process.argv[1] ?? "")) {
  try {
    const args = parseEvalArgs(process.argv.slice(2));
    const all = readExcerpts(args.excerpts);
    const jobs = all.filter((j) => splitOf(j.repo, j.runId) === args.split);
    const count = (l: Label) => jobs.filter((j) => j.label === l).length;
    console.log(`${args.split}: ${jobs.length} jobs (${count("flaky")} flaky, ${count("real")} real) ` +
      `from ${new Set(jobs.map((j) => `${j.repo}#${j.runId}`)).size} runs; ${all.length} excerpts in total\n`);
    const report: Record<string, BaselineResult> = {};
    for (const [name, classify] of Object.entries(BASELINES)) {
      const r = (report[name] = evaluate(jobs, classify));
      console.log(formatScores(name, r.overall));
      for (const [repo, s] of Object.entries(r.byRepo)) console.log(formatScores(`  ${repo}`, s));
      console.log("");
    }
    if (args.showErrors > 0) {
      const wrong = report["keyword rules"]!.decisions.filter((d) => d.label !== d.predicted);
      console.log(`keyword rules, first ${Math.min(args.showErrors, wrong.length)} of ${wrong.length} mistakes:`);
      for (const d of wrong.slice(0, args.showErrors)) {
        console.log(`  ${d.label} -> ${d.predicted} ${d.repo} ${d.jobName.slice(0, 50)} | ${d.rule ?? "no rule"} | ${(d.evidence ?? "").slice(0, 120)}`);
      }
    }
    mkdirSync("data/eval", { recursive: true });
    writeFileSync(`data/eval/${args.split}-baselines.json`, JSON.stringify(report, null, 2));
  } catch (err) {
    console.error(String(err));
    process.exit(1);
  }
}
