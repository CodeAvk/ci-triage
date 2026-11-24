import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildPrompt, classifyJobs, jobId, ResultCache, stopsRun, toDecision, verifyEvidence, type ModelResult,
} from "../src/classify/gemini.js";
import { parseClassifyArgs } from "../src/classify/run.js";
import type { JobExcerpt } from "../src/collect/excerpts.js";
import { DailyCapError, GeminiHttpError, generateJson, loadGeminiKey, pacificDate, UsageCounter } from "../src/gemini/client.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "ci-triage-cls-")); dirs.push(d); return d; };

const job = (id: number, label: "flaky" | "real" = "flaky", lines = ["Error: read ECONNRESET"]): JobExcerpt => ({
  repo: "o/r", runId: id, workflow: "CI", headSha: "s", createdAt: "", jobName: `test (${id})`, jobId: id, attempt: 1,
  failedSteps: ["Test"], label, outcomes: ["1:failure", "2:success"],
  excerpt: {
    totalLines: 200, totalChars: 9000, failingStep: "npm test", hasErrorMarker: true, chars: 0,
    lines: [{ n: 10, text: "##[group]Run npm test" }, ...lines.map((text, i) => ({ n: 150 + i, text })), { n: 199, text: "##[error]Process completed with exit code 1." }],
  },
});
const result = (j: JobExcerpt, label: "flaky" | "real", evidence = [150]): ModelResult =>
  ({ id: jobId(j), label, category: "network", evidence, reason: "r" });

describe("prompt", () => {
  it("shows each job's metadata and excerpt with line numbers, and never its label or re-run outcome", () => {
    const p = buildPrompt([job(1, "flaky"), job(2, "real")]);
    expect(p).toContain("=== Job o/r#1");
    expect(p).toContain("Job: test (2)");
    expect(p).toContain("Failing step: npm test");
    expect(p).toContain("L150: Error: read ECONNRESET");
    expect(p).toContain("… 139 lines skipped");
    expect(p).not.toMatch(/2:success|1:failure|"label"|label: (flaky|real)/);
  });
});

describe("evidence check", () => {
  it("accepts cited lines that are in the excerpt and rejects invented or missing ones", () => {
    const j = job(1);
    expect(verifyEvidence({ evidence: [150, 199] }, j)).toBe(true);
    expect(verifyEvidence({ evidence: [150, 151] }, j)).toBe(false); // 151 was not shown
    expect(verifyEvidence({ evidence: [] }, j)).toBe(false);
  });

  it("turns an unverifiable answer into an unsure decision scored as real", () => {
    const j = job(1);
    expect(toDecision(result(j, "flaky"), j)).toMatchObject({ label: "flaky", verified: true, evidence: { n: 150 } });
    expect(toDecision(result(j, "flaky", [42]), j)).toMatchObject({ label: "real", verified: false, rule: "gemini: unsure (evidence not found)" });
  });
});

describe("result cache", () => {
  it("is keyed by model and the exact excerpt, and survives a reload", () => {
    const file = join(tmp(), "r.json");
    const j = job(1);
    const c = new ResultCache(file);
    c.set("m1", j, result(j, "flaky"));
    expect(new ResultCache(file).get("m1", j)?.label).toBe("flaky");
    expect(c.get("m2", j)).toBeUndefined();
    const changed = { ...j, excerpt: { ...j.excerpt, lines: [...j.excerpt.lines, { n: 200, text: "more" }] } };
    expect(c.get("m1", changed)).toBeUndefined();
  });
});

describe("classifyJobs", () => {
  it("batches uncached jobs, caches every answer, and skips cached jobs next time", async () => {
    const cache = new ResultCache(join(tmp(), "r.json"));
    const jobs = [1, 2, 3, 4, 5].map((i) => job(i));
    const prompts: string[] = [];
    const generate = async (prompt: string) => {
      prompts.push(prompt);
      return { results: jobs.filter((j) => prompt.includes(`=== Job ${jobId(j)}\n`)).map((j) => result(j, "flaky")) };
    };
    let pauses = 0;
    const run = await classifyJobs(jobs, "m", cache, generate, 2, async () => { pauses++; });
    expect(pauses).toBe(2); // between the 3 requests, not before the first
    expect(run).toEqual({ asked: 5, unanswered: [], answered: 5, requests: 3, stopped: null });
    expect(prompts).toHaveLength(3);
    const again = await classifyJobs(jobs, "m", cache, generate, 2);
    expect(again.requests).toBe(0);
  });

  it("leaves jobs the model skipped or answered badly for a later run", async () => {
    const cache = new ResultCache(join(tmp(), "r.json"));
    const [a, b] = [job(1), job(2)];
    const bad = { id: jobId(b), label: "maybe", category: "x", evidence: [150], reason: "" } as unknown as ModelResult;
    const run = await classifyJobs([a, b], "m", cache, async () => ({ results: [result(a, "real"), bad] }), 10);
    expect(run.answered).toBe(1);
    expect(run.unanswered).toEqual(["o/r#2"]);
    expect(cache.get("m", b)).toBeUndefined();
  });

  it("stops cleanly at the daily cap or on overload, keeping earlier answers", async () => {
    const cache = new ResultCache(join(tmp(), "r.json"));
    const jobs = [1, 2, 3].map((i) => job(i));
    let n = 0;
    const run = await classifyJobs(jobs, "m", cache, async (prompt) => {
      if (++n === 2) throw new DailyCapError("daily cap of 15 requests reached");
      return { results: jobs.filter((j) => prompt.includes(`=== Job ${jobId(j)}\n`)).map((j) => result(j, "real")) };
    }, 1);
    expect(run).toMatchObject({ answered: 1, requests: 1, stopped: "daily cap of 15 requests reached" });
    expect(stopsRun(new GeminiHttpError(503, "high demand"))).toBe(true);
    expect(stopsRun(new GeminiHttpError(400, "bad"))).toBe(false);
    await expect(classifyJobs([job(9)], "m", new ResultCache(join(tmp(), "x.json")), async () => { throw new Error("bug"); })).rejects.toThrow("bug");
  });
});

describe("Gemini client", () => {
  it("counts requests per Pacific day and refuses past the cap", () => {
    const file = join(tmp(), "u.json");
    const now = () => new Date("2026-11-24T12:00:00Z");
    const u = new UsageCounter(file, 2, now);
    u.take();
    u.take();
    expect(u.left()).toBe(0);
    expect(() => u.take()).toThrow(DailyCapError);
    expect(new UsageCounter(file, 2, () => new Date("2026-11-25T12:00:00Z")).used()).toBe(0);
    expect(pacificDate(new Date("2026-11-25T07:00:00Z"))).toBe("2026-11-24");
  });

  it("sends JSON mode at temperature 0, parses the reply, and reports API errors", async () => {
    const u = new UsageCounter(join(tmp(), "u.json"), 5);
    let sent: { url: string; body: { generationConfig: { temperature: number; responseMimeType: string } }; key: string } | undefined;
    const ok = (async (url: string, init: RequestInit) => {
      sent = { url, body: JSON.parse(String(init.body)), key: (init.headers as Record<string, string>)["x-goog-api-key"]! };
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"results":[]}' }] } }] }));
    }) as unknown as typeof fetch;
    expect(await generateJson("p", {}, { model: "m", apiKey: "k", usage: u, fetchImpl: ok })).toEqual({ results: [] });
    expect(sent!.url).toContain("/models/m:generateContent");
    expect(sent!.body.generationConfig).toMatchObject({ temperature: 0, responseMimeType: "application/json" });
    expect(sent!.key).toBe("k");
    const err = (async () => new Response(JSON.stringify({ error: { message: "quota exceeded" } }), { status: 429 })) as unknown as typeof fetch;
    await expect(generateJson("p", {}, { model: "m", apiKey: "k", usage: u, fetchImpl: err })).rejects.toThrow(/429: quota exceeded/);
    expect(u.used()).toBe(2); // failed attempts count too
  });

  it("reads the key from the environment or .env", () => {
    expect(loadGeminiKey("nope", { GEMINI_API_KEY: "abc" })).toBe("abc");
    const env = join(tmp(), ".env");
    writeFileSync(env, "X=1\nGEMINI_API_KEY='xyz'\n");
    expect(loadGeminiKey(env, {})).toBe("xyz");
    expect(() => loadGeminiKey(join(tmp(), "none"), {})).toThrow(/No Gemini key/);
  });
});

describe("classify arguments", () => {
  it("defaults to the dev split and guards the held-out split, batch size and cap", () => {
    expect(parseClassifyArgs([])).toEqual({ split: "dev", model: "gemini-2.5-flash-lite", batch: 10, cap: 15, excerpts: "data/excerpts" });
    expect(() => parseClassifyArgs(["--split", "heldout"])).toThrow(/once/);
    expect(() => parseClassifyArgs(["--batch", "50"])).toThrow(/batch/);
    expect(() => parseClassifyArgs(["--cap", "100"])).toThrow(/cap/);
  });
});
