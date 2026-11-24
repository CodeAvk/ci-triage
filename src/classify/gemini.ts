/**
 * The AI classifier: Gemini reads trimmed excerpts, a batch of jobs per request, and returns for
 * each job a label (flaky or real), a category, the line numbers that support it and a short reason.
 *
 * Nothing the model says is trusted blindly: every cited line number must exist in the excerpt it
 * was shown (verifyEvidence). A decision without verifiable evidence counts as "unsure", and unsure
 * is scored as "real", the safe default (calling a real bug flaky gets it ignored).
 *
 * Only information available when a job fails is sent: repository, workflow, job name, failing
 * step and the excerpt. Labels never are. Results are cached per job, so each job costs a share of
 * one request once.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Decision, Label } from "../baseline/rules.js";
import type { JobExcerpt } from "../collect/excerpts.js";
import { DailyCapError, GeminiHttpError } from "../gemini/client.js";
import { renderExcerpt } from "../logs/trim.js";

export const PROMPT_VERSION = "v1";

export const CATEGORIES = [
  "network", "upstream-service", "download", "runner", "timeout", "flaky-test",
  "test-failure", "build-error", "lint-or-type", "config-or-policy", "dependency", "other",
] as const;

export interface ModelResult {
  id: string;
  label: Label;
  category: string;
  evidence: number[];
  reason: string;
}

export const RESULT_SCHEMA = {
  type: "OBJECT",
  properties: {
    results: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          id: { type: "STRING" },
          label: { type: "STRING", enum: ["flaky", "real"] },
          category: { type: "STRING", enum: [...CATEGORIES] },
          evidence: { type: "ARRAY", items: { type: "INTEGER" } },
          reason: { type: "STRING" },
        },
        required: ["id", "label", "category", "evidence", "reason"],
      },
    },
  },
  required: ["results"],
};

const INSTRUCTIONS = `You triage failed GitHub Actions jobs from public open-source repositories.

For each job below, decide:
- "flaky": the failure would most likely go away if the same job were re-run on the same commit with no code change. Typical causes: network or upstream service outages, rate limits, failed downloads, timeouts, out-of-memory or lost runners, race conditions, nondeterministic or order-dependent tests, build caches or test infrastructure misbehaving.
- "real": the job would fail again on the same commit. Typical causes: compile or type errors, lint failures, test assertions that fail because of the code under test, missing files, configuration or policy checks that the commit does not satisfy.

Rules:
- Use only the job's excerpt and its metadata. Lines are shown as "L<number>: <text>"; "… N lines skipped" marks removed lines.
- In "evidence", give the line numbers (the numbers after L) of the 1 to 3 lines that best support your decision. Cite only lines shown in that job's excerpt.
- If the excerpt gives no clear sign, still choose the more likely label and say so in "reason".
- "reason" is one short sentence.
- Return one result per job, with the job's id exactly as given.`;

export function jobId(j: Pick<JobExcerpt, "repo" | "jobId">): string {
  return `${j.repo}#${j.jobId}`;
}

export function buildPrompt(jobs: JobExcerpt[]): string {
  const blocks = jobs.map((j) => [
    `=== Job ${jobId(j)}`,
    `Repository: ${j.repo}`,
    `Workflow: ${j.workflow}`,
    `Job: ${j.jobName}`,
    `Failing step: ${j.excerpt.failingStep ?? "unknown"}`,
    renderExcerpt(j.excerpt),
  ].join("\n"));
  return `${INSTRUCTIONS}\n\n${blocks.join("\n\n")}`;
}

/** True when the result cites at least one line, and every cited line is in the excerpt. */
export function verifyEvidence(r: Pick<ModelResult, "evidence">, j: JobExcerpt): boolean {
  const shown = new Set(j.excerpt.lines.map((l) => l.n));
  return r.evidence.length > 0 && r.evidence.every((n) => shown.has(n));
}

export interface GeminiDecision extends Decision {
  verified: boolean;
  category: string;
  reason: string;
}

/** The model's result as a decision; unverifiable evidence makes it "unsure", scored as real. */
export function toDecision(r: ModelResult, j: JobExcerpt): GeminiDecision {
  const verified = verifyEvidence(r, j);
  const first = j.excerpt.lines.find((l) => l.n === r.evidence[0]) ?? null;
  return {
    label: verified ? r.label : "real",
    rule: verified ? `gemini: ${r.category}` : "gemini: unsure (evidence not found)",
    evidence: verified ? first : null,
    verified, category: r.category, reason: r.reason,
  };
}

/** Results keyed by model, prompt version and the exact excerpt, so a changed excerpt is re-asked. */
export class ResultCache {
  private data: Record<string, ModelResult> = {};
  constructor(private readonly file: string) {
    if (existsSync(file)) this.data = JSON.parse(readFileSync(file, "utf8")) as Record<string, ModelResult>;
  }
  static key(model: string, j: JobExcerpt): string {
    return createHash("sha256").update(`${model}\n${PROMPT_VERSION}\n${jobId(j)}\n${renderExcerpt(j.excerpt)}`).digest("hex");
  }
  get(model: string, j: JobExcerpt): ModelResult | undefined {
    return this.data[ResultCache.key(model, j)];
  }
  set(model: string, j: JobExcerpt, r: ModelResult): void {
    this.data[ResultCache.key(model, j)] = r;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.data, null, 1));
  }
}

export type Generate = (prompt: string, schema: object) => Promise<{ results: ModelResult[] }>;

export interface ClassifyRun {
  asked: number; // jobs sent in this run
  unanswered: string[]; // ids sent but missing or malformed in the reply
  answered: number; // jobs that came back with a usable result
  requests: number;
  stopped: string | null; // why the run ended early, if it did
}

/** Errors that end a batch run cleanly: the daily cap, rate limits, server overload. */
export function stopsRun(err: unknown): boolean {
  return err instanceof DailyCapError || (err instanceof GeminiHttpError && [429, 500, 503].includes(err.status));
}

/** Ask the model about every uncached job, `batch` jobs per request, until done or stopped. */
export async function classifyJobs(
  jobs: JobExcerpt[], model: string, cache: ResultCache, generate: Generate, batch = 10,
  pause: () => Promise<void> = async () => undefined, // between requests: the free tier allows 10 a minute
): Promise<ClassifyRun> {
  const todo = jobs.filter((j) => !cache.get(model, j));
  const run: ClassifyRun = { asked: 0, unanswered: [], answered: 0, requests: 0, stopped: null };
  for (let i = 0; i < todo.length; i += batch) {
    if (i > 0) await pause();
    const chunk = todo.slice(i, i + batch);
    let reply: { results: ModelResult[] };
    try {
      run.requests++;
      reply = await generate(buildPrompt(chunk), RESULT_SCHEMA);
    } catch (err) {
      if (!stopsRun(err)) throw err;
      run.requests -= err instanceof DailyCapError ? 1 : 0; // the cap is checked before sending
      run.stopped = (err as Error).message;
      break;
    }
    run.asked += chunk.length;
    const byId = new Map(reply.results.map((r) => [r.id, r]));
    for (const j of chunk) {
      const r = byId.get(jobId(j));
      if (r && (r.label === "flaky" || r.label === "real") && Array.isArray(r.evidence)) {
        cache.set(model, j, r);
        run.answered++;
      } else {
        run.unanswered.push(jobId(j));
      }
    }
  }
  return run;
}
