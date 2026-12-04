/**
 * Ask Gemini about the jobs of one split, within the daily request cap.
 *
 * Kept as the record of the Gate 1 experiment, which the AI step did not pass (docs/GEMINI.md).
 * Both held-out splits are spent, so only dev can be classified; evaluate still reproduces the
 * held-out results from the cached answers.
 *
 * Usage: npm run classify -- [--split dev] [--model gemini-2.5-flash-lite] [--prompt v3] [--batch 10] [--cap 15]
 *
 * Cached jobs cost nothing; a run that hits the cap or a temporary API error stops cleanly, and the
 * same command finishes the rest on a later day. Scores come from `npm run evaluate`.
 * Needs GEMINI_API_KEY. Only excerpts of public CI logs are sent.
 */
import { readExcerpts } from "../collect/excerpts.js";
import { jobsInSplit, parseSplit, SPENT_SPLITS, type Split } from "../eval/metrics.js";
import { DEFAULT_DAILY_CAP, DEFAULT_MODEL, generateJson, loadGeminiKey, UsageCounter } from "../gemini/client.js";
import { classifyJobs, PROMPT_VERSION, PROMPTS, ResultCache, type Generate, type PromptVersionId } from "./gemini.js";

export interface ClassifyArgs {
  split: Split;
  model: string;
  prompt: PromptVersionId;
  batch: number;
  cap: number;
  excerpts: string;
}

export function parseClassifyArgs(argv: string[]): ClassifyArgs {
  const get = (flag: string) => { const i = argv.indexOf(flag); return i === -1 ? undefined : argv[i + 1]; };
  const split = parseSplit(argv, get("--split"));
  if (split !== "dev") {
    throw new Error(`the ${split} split was scored on ${SPENT_SPLITS[split]} and is spent: Gate 1 is decided, so new answers are gathered on dev only`);
  }
  const batch = Number(get("--batch") ?? "10");
  const cap = Number(get("--cap") ?? String(DEFAULT_DAILY_CAP));
  if (!Number.isInteger(batch) || batch < 1 || batch > 25) throw new Error(`--batch must be 1..25: ${batch}`);
  if (!Number.isInteger(cap) || cap < 1 || cap > 20) throw new Error(`--cap must be 1..20: ${cap}`);
  const prompt = (get("--prompt") ?? PROMPT_VERSION) as PromptVersionId;
  if (!(prompt in PROMPTS)) throw new Error(`--prompt must be one of ${Object.keys(PROMPTS).join(", ")}: ${prompt}`);
  return { split, model: get("--model") ?? DEFAULT_MODEL, prompt, batch, cap, excerpts: get("--excerpts") ?? "data/excerpts" };
}

export const cacheFile = (model: string) => `data/gemini/results-${model}.json`;

if (/classify[\\/]run\.ts$/.test(process.argv[1] ?? "")) {
  (async () => {
    const args = parseClassifyArgs(process.argv.slice(2));
    const jobs = jobsInSplit(readExcerpts(args.excerpts), args.split);
    const usage = new UsageCounter(`data/usage/generate-${args.model}.json`, args.cap);
    const cache = new ResultCache(cacheFile(args.model));
    const apiKey = loadGeminiKey();
    const before = jobs.filter((j) => cache.get(args.model, j, args.prompt)).length;
    console.log(`${args.split}, prompt ${args.prompt}: ${jobs.length} jobs, ${before} already answered; ${usage.left()} requests left today`);
    const run = await classifyJobs(jobs, args.model, cache,
      (prompt, schema) => generateJson<Awaited<ReturnType<Generate>>>(prompt, schema, { model: args.model, apiKey, usage }), args.batch,
      () => new Promise((r) => setTimeout(r, 7000)), // the free tier allows 10 requests a minute (measured 2026-11-24)
      PROMPTS[args.prompt]);
    const after = jobs.filter((j) => cache.get(args.model, j, args.prompt)).length;
    if (run.unanswered.length) console.log(`no usable answer for: ${run.unanswered.join(", ")}`);
    console.log(`asked ${run.asked}, answered ${run.answered}, requests ${run.requests}; ` +
      `now ${after} of ${jobs.length} answered${run.stopped ? `; stopped: ${run.stopped}` : ""}`);
  })().catch((err) => {
    console.error(String(err));
    process.exit(1);
  });
}
