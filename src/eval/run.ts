/**
 * Score the baselines on the frozen excerpts.
 *
 * Usage: npm run evaluate -- [--split dev] [--excerpts data/excerpts] [--show-errors 10]
 *        npm run evaluate -- --split heldout2 --heldout-once  (held-out splits: run once, never tune on them)
 *
 * Prints overall and per-repository scores for "always real", the keyword rules and, when
 * `npm run classify` has answered jobs of this split, Gemini. All methods are scored on the same
 * jobs: if Gemini has answered only some, every method is scored on that subset and the line says so.
 * When Gemini has answered every job of the split, it also prints the Gate 1 verdict (src/eval/gate.ts).
 * Writes the report to data/eval/<split>-report.json.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { alwaysReal, classifyByRules, type Decision, type Label } from "../baseline/rules.js";
import { cacheFile } from "../classify/run.js";
import { PROMPTS, ResultCache, toDecision, type PromptVersionId } from "../classify/gemini.js";
import { readExcerpts, type JobExcerpt } from "../collect/excerpts.js";
import { DEFAULT_MODEL } from "../gemini/client.js";
import { formatVerdict, gateVerdict } from "./gate.js";
import { bootstrapDiff, jobsInSplit, parseSplit, score, type Scores, type Split } from "./metrics.js";

export interface EvalArgs {
  split: Split;
  excerpts: string;
  showErrors: number;
  model: string;
}

export function parseEvalArgs(argv: string[]): EvalArgs {
  const get = (flag: string) => { const i = argv.indexOf(flag); return i === -1 ? undefined : argv[i + 1]; };
  const split = parseSplit(argv, get("--split"));
  const showErrors = Number(get("--show-errors") ?? "0");
  return { split, excerpts: get("--excerpts") ?? "data/excerpts", showErrors, model: get("--model") ?? DEFAULT_MODEL };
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
    const inSplit = jobsInSplit(all, args.split);
    const cache = new ResultCache(cacheFile(args.model));
    // Every prompt version with answers in this split is scored, all on the jobs every version answered.
    const versions = (Object.keys(PROMPTS) as PromptVersionId[]).filter((v) => inSplit.some((j) => cache.get(args.model, j, v)));
    const methods: Record<string, (e: JobExcerpt) => Decision> = { ...BASELINES };
    const jobs = inSplit.filter((j) => versions.every((v) => cache.get(args.model, j, v)));
    if (jobs.length < inSplit.length) {
      console.log(`Gemini (prompt ${versions.join(" and ")}) has answered ${jobs.length} of ${inSplit.length} ${args.split} jobs: every method below is scored on those ${jobs.length}.`);
    }
    for (const v of versions) {
      methods[`gemini (${args.model}, ${v})`] = (e) => toDecision(cache.get(args.model, e, v)!, e);
      const verified = jobs.filter((j) => toDecision(cache.get(args.model, j, v)!, j).verified).length;
      console.log(`Gemini ${v} evidence found in the excerpt: ${verified} of ${jobs.length} (${((100 * verified) / jobs.length).toFixed(1)}%)`);
    }
    const count = (l: Label) => jobs.filter((j) => j.label === l).length;
    console.log(`${args.split}: ${jobs.length} jobs (${count("flaky")} flaky, ${count("real")} real) ` +
      `from ${new Set(jobs.map((j) => `${j.repo}#${j.runId}`)).size} runs; ${all.length} excerpts in total\n`);
    const report: Record<string, BaselineResult> = {};
    for (const [name, classify] of Object.entries(methods)) {
      const r = (report[name] = evaluate(jobs, classify));
      console.log(formatScores(name, r.overall));
      for (const [repo, s] of Object.entries(r.byRepo)) console.log(formatScores(`  ${repo}`, s));
      console.log("");
    }
    // How sure is the gap to the keyword rules? Resample whole runs, since jobs of one run share a cause.
    const byRun = new Map<string, number[]>();
    jobs.forEach((j, i) => byRun.set(`${j.repo}#${j.runId}`, [...(byRun.get(`${j.repo}#${j.runId}`) ?? []), i]));
    const pairs = (name: string) => report[name]!.decisions.map((d): [Label, Label] => [d.label, d.predicted]);
    const complete = jobs.length === inSplit.length;
    for (const v of versions) {
      const name = `gemini (${args.model}, ${v})`;
      const b = bootstrapDiff(pairs("keyword rules"), pairs(name), [...byRun.values()]);
      console.log(`${name} minus keyword rules, macro-F1, 95% bootstrap interval over ${byRun.size} runs: ` +
        `[${f(b.low)}, ${f(b.high)}]; share of resamples with a lead of 0.10 or more: ${f(b.atLeastMargin)}`);
      // Only a full split gives a verdict; on a part of it the numbers are a progress check, not the gate.
      if (!complete) continue;
      const verified = jobs.filter((j) => toDecision(cache.get(args.model, j, v)!, j).verified).length / jobs.length;
      console.log(formatVerdict(`${name} on ${args.split}`, gateVerdict(report[name]!.overall, report["keyword rules"]!.overall, verified, b.low)));
    }
    if (!complete && versions.length) console.log(`No Gate 1 verdict: Gemini has answered ${jobs.length} of ${inSplit.length} ${args.split} jobs.`);
    if (args.showErrors > 0) {
      for (const name of Object.keys(methods).filter((n) => n !== "always real")) {
        const wrong = report[name]!.decisions.filter((d) => d.label !== d.predicted);
        console.log(`${name}, first ${Math.min(args.showErrors, wrong.length)} of ${wrong.length} mistakes:`);
        for (const d of wrong.slice(0, args.showErrors)) {
          console.log(`  ${d.label} -> ${d.predicted} ${d.repo} ${d.jobName.slice(0, 50)} | ${d.rule ?? "no rule"} | ${(d.evidence ?? "").slice(0, 120)}`);
        }
        console.log("");
      }
    }
    mkdirSync("data/eval", { recursive: true });
    writeFileSync(`data/eval/${args.split}-report.json`, JSON.stringify(report, null, 2));
  } catch (err) {
    console.error(String(err));
    process.exit(1);
  }
}
