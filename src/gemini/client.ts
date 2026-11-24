/**
 * Gemini text generation with JSON output, under a hard daily request cap.
 *
 * Free-tier text limits are not published (the docs point to AI Studio); this account measured
 * about 20 generateContent requests a day for gemini-2.5-flash-lite in an earlier project. The cap
 * here is lower and counts every HTTP attempt, failed ones included. The quota belongs to the
 * Google project behind the key, so other projects using the same key share it.
 * Only excerpts of public CI logs are ever sent; free-tier content may be used by Google.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const BASE = "https://generativelanguage.googleapis.com/v1beta/models";
export const DEFAULT_MODEL = "gemini-2.5-flash-lite";
export const DEFAULT_DAILY_CAP = 15;

export class GeminiHttpError extends Error {
  constructor(readonly status: number, detail: string) {
    super(`Gemini HTTP ${status}: ${detail}`);
  }
}

export class DailyCapError extends Error {}

/** The quota day: Google resets daily limits at midnight Pacific time. */
export function pacificDate(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(now);
}

/** Per-model request counter on disk, so the cap holds across runs on the same day. */
export class UsageCounter {
  constructor(private readonly file: string, private readonly cap = DEFAULT_DAILY_CAP, private readonly now = () => new Date()) {}

  used(): number {
    if (!existsSync(this.file)) return 0;
    const saved = JSON.parse(readFileSync(this.file, "utf8")) as { date: string; count: number };
    return saved.date === pacificDate(this.now()) ? saved.count : 0;
  }

  left(): number {
    return Math.max(0, this.cap - this.used());
  }

  /** Record one request, or throw before sending if the cap is reached. */
  take(): void {
    const count = this.used();
    if (count >= this.cap) {
      throw new DailyCapError(`daily cap of ${this.cap} requests reached for ${pacificDate(this.now())} (Pacific); try after midnight Pacific`);
    }
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify({ date: pacificDate(this.now()), count: count + 1 }));
  }
}

export interface GenerateOptions {
  model: string;
  apiKey: string;
  usage: UsageCounter;
  fetchImpl?: typeof fetch;
}

/** One prompt in, the model's JSON reply out, constrained by `schema` (OpenAPI subset). */
export async function generateJson<T>(prompt: string, schema: object, opts: GenerateOptions): Promise<T> {
  opts.usage.take();
  const res = await (opts.fetchImpl ?? fetch)(`${BASE}/${opts.model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": opts.apiKey },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0, responseMimeType: "application/json", responseSchema: schema },
    }),
  });
  const text = await res.text();
  if (!res.ok) {
    let detail = text;
    try {
      detail = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? text;
    } catch {
      /* not JSON: keep the raw text */
    }
    throw new GeminiHttpError(res.status, detail.replace(/\s+/g, " ").slice(0, 500));
  }
  const data = JSON.parse(text) as {
    candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
    promptFeedback?: { blockReason?: string };
  };
  const candidate = data.candidates?.[0];
  const out = candidate?.content?.parts?.map((p) => p.text ?? "").join("");
  if (!out) {
    throw new Error(`no text in Gemini reply (finishReason ${candidate?.finishReason ?? "none"}, ` +
      `blockReason ${data.promptFeedback?.blockReason ?? "none"})`);
  }
  return JSON.parse(out) as T;
}

/** The Gemini key from GEMINI_API_KEY, or from a `GEMINI_API_KEY=...` line in .env. Never logged. */
export function loadGeminiKey(envPath = ".env", env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.GEMINI_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  if (existsSync(envPath)) {
    for (const raw of readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const m = raw.trim().match(/^GEMINI_API_KEY\s*=\s*["']?([^"'\s]+)["']?$/);
      if (m) return m[1]!;
    }
  }
  throw new Error("No Gemini key found. Set GEMINI_API_KEY or add it to .env");
}
