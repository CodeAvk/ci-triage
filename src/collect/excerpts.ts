/**
 * Download the log of every labelled job, trim it, and keep only the excerpt.
 *
 * Usage: npm run excerpts -- [--labels data/labels] [--out data/excerpts] [--budget 6000] [--max-requests 800]
 *
 * One JSON file per job: its label fields plus the trimmed excerpt (src/logs/trim.ts). The full log
 * is not stored. Jobs whose excerpt already exists are skipped, so the command can be repeated.
 * Logs expire on GitHub (90 days by default), so excerpts are the frozen copy used for evaluation.
 * Needs GITHUB_TOKEN.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GitHub, GitHubError, loadToken, RequestBudgetError } from "../github/client.js";
import { trimLog, type Excerpt } from "../logs/trim.js";
import type { LabelledJob } from "./labels.js";

export interface JobExcerpt extends LabelledJob {
  excerpt: Excerpt;
}

export function readLabels(dir: string): LabelledJob[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort()
    .flatMap((f) => readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as LabelledJob));
}

export const excerptFile = (out: string, j: Pick<LabelledJob, "repo" | "jobId">) =>
  join(out, `${j.repo.replace("/", "__")}__${j.jobId}.json`);

export function readExcerpts(dir: string): JobExcerpt[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".json")).sort()
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as JobExcerpt);
}

export interface FetchSummary {
  fetched: number;
  skipped: number;
  gone: number; // logs no longer available (expired or deleted)
  stopped: string | null;
}

export async function fetchExcerpts(
  jobs: LabelledJob[], out: string, gh: GitHub, budget = 6000, log: (s: string) => void = console.log,
): Promise<FetchSummary> {
  mkdirSync(out, { recursive: true });
  const s: FetchSummary = { fetched: 0, skipped: 0, gone: 0, stopped: null };
  try {
    for (const job of jobs) {
      const file = excerptFile(out, job);
      if (existsSync(file)) { s.skipped++; continue; }
      let text: string;
      try {
        text = await gh.jobLog(job.repo, job.jobId);
      } catch (err) {
        if (err instanceof GitHubError && (err.status === 404 || err.status === 410)) { s.gone++; continue; }
        throw err;
      }
      const record: JobExcerpt = { ...job, excerpt: trimLog(text, { budget }) };
      writeFileSync(file, JSON.stringify(record));
      s.fetched++;
      if (s.fetched % 25 === 0) log(`fetched ${s.fetched} (requests ${gh.requests})`);
    }
  } catch (err) {
    if (!(err instanceof RequestBudgetError)) throw err;
    s.stopped = err.message;
  }
  return s;
}

function arg(argv: string[], flag: string, fallback: string): string {
  const i = argv.indexOf(flag);
  return i === -1 ? fallback : argv[i + 1]!;
}

if (/collect[\\/]excerpts\.ts$/.test(process.argv[1] ?? "")) {
  const argv = process.argv.slice(2);
  const jobs = readLabels(arg(argv, "--labels", "data/labels"));
  const gh = new GitHub({ token: loadToken(), maxRequests: Number(arg(argv, "--max-requests", "800")) });
  fetchExcerpts(jobs, arg(argv, "--out", "data/excerpts"), gh, Number(arg(argv, "--budget", "6000")))
    .then((s) => console.log(`labelled jobs ${jobs.length}: fetched ${s.fetched}, already had ${s.skipped}, ` +
      `log gone ${s.gone}, requests ${gh.requests}${s.stopped ? ` (stopped: ${s.stopped})` : ""}`))
    .catch((err) => {
      console.error(String(err));
      process.exit(1);
    });
}
