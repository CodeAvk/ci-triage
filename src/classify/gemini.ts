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

/** The prompt used by default; older versions stay so their cached answers can still be scored. */
export const PROMPT_VERSION = "v3";
export type PromptVersionId = "v1" | "v2" | "v3";

export const CATEGORIES = [
  "network", "upstream-service", "download", "runner", "timeout", "flaky-test",
  "test-failure", "build-error", "lint-or-type", "config-or-policy", "dependency", "other",
] as const;

export interface ModelResult {
  id: string;
  label: Label;
  category: string;
  evidence: number[]; // line numbers in this job's excerpt; 0 marks a citation that is not this job's
  reason: string;
  cited?: string[]; // v2: the citations exactly as the model wrote them, kept for audit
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

export const RESULT_SCHEMA_V2 = {
  ...RESULT_SCHEMA,
  properties: {
    results: {
      ...RESULT_SCHEMA.properties.results,
      items: {
        ...RESULT_SCHEMA.properties.results.items,
        properties: { ...RESULT_SCHEMA.properties.results.items.properties, evidence: { type: "ARRAY", items: { type: "STRING" } } },
      },
    },
  },
};

const INSTRUCTIONS_V1 = `You triage failed GitHub Actions jobs from public open-source repositories.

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

/** v1 prompt: jobs named by "repo#jobId", lines by plain "L<n>". */
export function buildPrompt(jobs: JobExcerpt[]): string {
  const blocks = jobs.map((j) => [
    `=== Job ${jobId(j)}`,
    `Repository: ${j.repo}`,
    `Workflow: ${j.workflow}`,
    `Job: ${j.jobName}`,
    `Failing step: ${j.excerpt.failingStep ?? "unknown"}`,
    renderExcerpt(j.excerpt),
  ].join("\n"));
  return `${INSTRUCTIONS_V1}\n\n${blocks.join("\n\n")}`;
}

/*
 * v2, written after reading the v1 mistakes on dev (docs/GEMINI.md), so dev scores for v2 are
 * optimistic; the held-out split is the honest test.
 * - With 14 to 20 jobs per request, v1 cited line numbers that belonged to other jobs. In v2 every
 *   line carries its job's short tag ("J3-L150"), and a citation with another job's tag fails the check.
 * - v1 called some clear flakes real (a test timeout, an npm registry 404). v2 spells those cases out.
 */
const INSTRUCTIONS_V2 = `You triage failed GitHub Actions jobs from public open-source repositories.

For each job below, decide whether re-running the same job on the same commit, with no code change, would most likely pass.
- "flaky": a re-run would most likely pass. The failure comes from the environment or from chance, not from the code under test. Count these as flaky:
  - network errors (ECONNRESET, ETIMEDOUT, DNS failures, "socket hang up", TLS errors) and rate limits (HTTP 429);
  - HTTP 404, 5xx or other errors from package registries, download hosts, container registries or other external services during setup, install or download steps;
  - timeouts: a test or step that exceeded its time limit ("Exceeded timeout", "timed out", "deadline exceeded"), unless the excerpt shows the code hanging the same way every time;
  - runner problems: lost runner, out of memory, killed process (exit code 137 or 143), no space left on device, file locks or permission errors on temporary files (EPERM, EBUSY);
  - tests whose failure depends on timing, ordering, ports or shared state, and test infrastructure that crashed;
  - a log that stops without any error: it was most likely cut off by a runner problem.
- "real": a re-run would fail again. Compile, type or lint errors; test assertions that fail because of the code under test; missing files or symbols; configuration or policy checks that the commit does not satisfy.

Rules:
- Use only the job's metadata and excerpt. Each job has a short tag like J3. Its lines are shown as "J3-L<number>: <text>"; "… N lines skipped" marks removed lines.
- In "evidence", give 1 to 3 citations exactly as written before the colon, for example "J3-L150". Cite only lines of the job you are answering about.
- If the excerpt gives no clear sign, still choose the more likely label and say so in "reason".
- "reason" is one short sentence.
- Return one result per job, with "id" set to the job's tag (for example "J3").`;

/** v2 prompt: each job gets a tag J1..Jn for this request, and every excerpt line is prefixed with it. */
export function buildPromptV2(jobs: JobExcerpt[]): string {
  const blocks = jobs.map((j, k) => [
    `=== J${k + 1}: ${jobId(j)}`,
    `Repository: ${j.repo}`,
    `Workflow: ${j.workflow}`,
    `Job: ${j.jobName}`,
    `Failing step: ${j.excerpt.failingStep ?? "unknown"}`,
    renderExcerpt(j.excerpt).replace(/^L(\d+): /gm, `J${k + 1}-L$1: `),
  ].join("\n"));
  return `${INSTRUCTIONS_V2}\n\n${blocks.join("\n\n")}`;
}

/** A v2 citation as a line number, or 0 (never a shown line) when it is malformed or names another job. */
export function parseCitation(c: string, tag: string): number {
  const m = /^(J\d+)-L(\d+)$/.exec(c.trim());
  return m && m[1] === tag ? Number(m[2]) : 0;
}

/*
 * v3, written after the v2 result on dev (docs/GEMINI.md), so its dev scores are optimistic too.
 * In 16 v2 answers the category was a flaky one ("download", "timeout", ...) but the label was
 * "real". v3 does not ask for a label at all: the model names the category, and the label follows
 * from the category through a fixed table, so the two cannot disagree. Citations stay job-scoped.
 */
export const CATEGORY_LABEL: Record<(typeof CATEGORIES)[number], Label> = {
  "network": "flaky", "upstream-service": "flaky", "download": "flaky", "runner": "flaky", "timeout": "flaky", "flaky-test": "flaky",
  "test-failure": "real", "build-error": "real", "lint-or-type": "real", "config-or-policy": "real", "dependency": "real", "other": "real",
};

export const RESULT_SCHEMA_V3 = {
  type: "OBJECT",
  properties: {
    results: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          id: { type: "STRING" },
          category: { type: "STRING", enum: [...CATEGORIES] },
          evidence: { type: "ARRAY", items: { type: "STRING" } },
          reason: { type: "STRING" },
        },
        required: ["id", "category", "evidence", "reason"],
        propertyOrdering: ["id", "category", "evidence", "reason"],
      },
    },
  },
  required: ["results"],
};

const INSTRUCTIONS_V3 = `You triage failed GitHub Actions jobs from public open-source repositories.

For each job below, name the category that best explains why it failed. Pick exactly one:

Causes a re-run on the same commit would most likely clear:
- "network": connection resets or timeouts, DNS or TLS failures, "socket hang up", rate limits (HTTP 429).
- "upstream-service": an external service or API failed or answered badly (HTTP 5xx, invalid response, service unavailable).
- "download": a package, binary, action or image could not be fetched, including HTTP 404 or 5xx from package registries and download hosts.
- "runner": lost runner, out of memory, killed process (exit code 137 or 143), no space left on device, file locks or permission errors on temporary files (EPERM, EBUSY), or a log that stops without any error.
- "timeout": a test or step exceeded its time limit ("Exceeded timeout", "timed out", "deadline exceeded"), unless the excerpt shows the code hanging the same way every time.
- "flaky-test": a test whose failure depends on timing, ordering, ports or shared state, or test infrastructure that crashed.

Causes that would fail again on the same commit:
- "test-failure": a test assertion that fails because of the code under test.
- "build-error": compile or bundling errors, missing files or symbols.
- "lint-or-type": lint, format or type-check errors.
- "config-or-policy": a configuration, title, label or policy check that the commit does not satisfy.
- "dependency": a dependency that resolves but is incompatible, or a lockfile that does not match.
- "other": anything else, or no clear sign.

Rules:
- Use only the job's metadata and excerpt. Each job has a short tag like J3. Its lines are shown as "J3-L<number>: <text>"; "… N lines skipped" marks removed lines.
- In "evidence", give 1 to 3 citations exactly as written before the colon, for example "J3-L150". Cite only lines of the job you are answering about.
- "reason" is one short sentence.
- Return one result per job, with "id" set to the job's tag (for example "J3").`;

/** v3 prompt: v2's tagged jobs and lines, with category-only instructions. */
export function buildPromptV3(jobs: JobExcerpt[]): string {
  return buildPromptV2(jobs).replace(INSTRUCTIONS_V2, INSTRUCTIONS_V3);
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
  static key(model: string, j: JobExcerpt, version: PromptVersionId = PROMPT_VERSION): string {
    return createHash("sha256").update(`${model}\n${version}\n${jobId(j)}\n${renderExcerpt(j.excerpt)}`).digest("hex");
  }
  get(model: string, j: JobExcerpt, version: PromptVersionId = PROMPT_VERSION): ModelResult | undefined {
    return this.data[ResultCache.key(model, j, version)];
  }
  set(model: string, j: JobExcerpt, r: ModelResult, version: PromptVersionId = PROMPT_VERSION): void {
    this.data[ResultCache.key(model, j, version)] = r;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.data, null, 1));
  }
}

/** How one prompt version builds a request and maps the reply back to jobs. */
export interface PromptVersion {
  id: PromptVersionId;
  schema: object;
  build(jobs: JobExcerpt[]): string;
  /** The id the reply uses for the k-th job of the request. */
  replyId(j: JobExcerpt, k: number): string;
  /** The reply's evidence as line numbers, or null if it is not the expected shape. */
  evidence(raw: unknown, k: number): { evidence: number[]; cited?: string[] } | null;
  /** The reply's label, or null if it has none that can be used. */
  label(r: RawResult): Label | null;
}

/** One result as the model returns it, before it is checked and mapped. */
export type RawResult = { id: string; category: string; reason: string; evidence: unknown; label?: unknown };

const statedLabel = (r: RawResult): Label | null => (r.label === "flaky" || r.label === "real" ? r.label : null);
const taggedEvidence = (raw: unknown, k: number) => (Array.isArray(raw) && raw.every((c) => typeof c === "string")
  ? { evidence: (raw as string[]).map((c) => parseCitation(c, `J${k + 1}`)), cited: raw as string[] }
  : null);

export const PROMPTS: Record<PromptVersionId, PromptVersion> = {
  v1: {
    id: "v1", schema: RESULT_SCHEMA, build: buildPrompt,
    replyId: (j) => jobId(j),
    evidence: (raw) => (Array.isArray(raw) && raw.every((n) => typeof n === "number") ? { evidence: raw as number[] } : null),
    label: statedLabel,
  },
  v2: {
    id: "v2", schema: RESULT_SCHEMA_V2, build: buildPromptV2,
    replyId: (_j, k) => `J${k + 1}`, evidence: taggedEvidence, label: statedLabel,
  },
  v3: {
    id: "v3", schema: RESULT_SCHEMA_V3, build: buildPromptV3,
    replyId: (_j, k) => `J${k + 1}`, evidence: taggedEvidence,
    label: (r) => (Object.hasOwn(CATEGORY_LABEL, r.category) ? CATEGORY_LABEL[r.category as keyof typeof CATEGORY_LABEL] : null),
  },
};

/** The raw reply; evidence is numbers (v1) or citation strings (v2, v3) until mapped. */
export type Generate = (prompt: string, schema: object) => Promise<{ results: RawResult[] }>;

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
  prompt: PromptVersion = PROMPTS[PROMPT_VERSION],
): Promise<ClassifyRun> {
  const todo = jobs.filter((j) => !cache.get(model, j, prompt.id));
  const run: ClassifyRun = { asked: 0, unanswered: [], answered: 0, requests: 0, stopped: null };
  for (let i = 0; i < todo.length; i += batch) {
    if (i > 0) await pause();
    const chunk = todo.slice(i, i + batch);
    let reply: Awaited<ReturnType<Generate>>;
    try {
      run.requests++;
      reply = await generate(prompt.build(chunk), prompt.schema);
    } catch (err) {
      if (!stopsRun(err)) throw err;
      run.requests -= err instanceof DailyCapError ? 1 : 0; // the cap is checked before sending
      run.stopped = (err as Error).message;
      break;
    }
    run.asked += chunk.length;
    const byId = new Map(reply.results.map((r) => [r.id, r]));
    for (const [k, j] of chunk.entries()) {
      const r = byId.get(prompt.replyId(j, k));
      const ev = r ? prompt.evidence(r.evidence, k) : null;
      const label = r ? prompt.label(r) : null;
      if (r && ev && label) {
        cache.set(model, j, { id: jobId(j), label, category: r.category, reason: r.reason, ...ev }, prompt.id);
        run.answered++;
      } else {
        run.unanswered.push(jobId(j));
      }
    }
  }
  return run;
}
