import { describe, expect, it } from "vitest";
import { alwaysReal, classifyByRules, FLAKY_RULES } from "../src/baseline/rules.js";
import type { JobExcerpt } from "../src/collect/excerpts.js";
import { evaluate, parseEvalArgs } from "../src/eval/run.js";
import { bootstrapDiff, loadRound1, parseSplit, score, splitOf } from "../src/eval/metrics.js";
import type { Excerpt } from "../src/logs/trim.js";

const excerpt = (texts: string[], hasErrorMarker = true): Excerpt => ({
  totalLines: 100, totalChars: 5000, failingStep: "npm test", hasErrorMarker, chars: 0,
  lines: texts.map((text, i) => ({ n: 90 + i, text })),
});

describe("keyword rules", () => {
  const cases: [string, string, string | null][] = [
    ["Error: read ECONNRESET", "flaky", "network"],
    ["curl: (6) Could not resolve host: registry.npmjs.org", "flaky", "network"],
    ["HttpError: API rate limit exceeded for installation", "flaky", "upstream service"],
    ["npm ERR! 503 Service Unavailable - GET https://registry.npmjs.org/x", "flaky", "upstream service"],
    ["error: downloading 'https://github.com/x/y.tar.gz' failed", "flaky", "download"],
    ["##[error]No space left on device", "flaky", "runner"],
    ["Error: Exceeded timeout of 5000 ms for a test.", "flaky", "timeout"],
    ["error[E0425]: cannot find value `x` in this scope", "real", null],
    ["AssertionError: expected 200 to equal 404", "real", null],
    ["  --timeout-minutes 30", "real", null], // a flag, not a timeout
    ["Compiling static_assertions v1.1.0", "real", null],
  ];
  it.each(cases)("%s -> %s", (line, label, rule) => {
    const d = classifyByRules(excerpt([line, "##[error]Process completed with exit code 1."]));
    expect([d.label, d.rule]).toEqual([label, rule]);
    if (rule) expect(d.evidence).toEqual({ n: 90, text: line });
  });

  it("calls a log that stops without an error marker flaky, citing its last line", () => {
    const d = classifyByRules(excerpt(["building...", "  file 99"], false));
    expect(d).toEqual({ label: "flaky", rule: "log cut off", evidence: { n: 91, text: "  file 99" } });
  });

  it("has named rules and an always-real baseline", () => {
    expect(FLAKY_RULES.map((r) => r.name)).toEqual(["network", "upstream service", "download", "runner", "timeout"]);
    expect(alwaysReal()).toEqual({ label: "real", rule: null, evidence: null });
  });
});

describe("score", () => {
  it("computes accuracy, per-class precision and recall, macro-F1 and the confusion counts", () => {
    const s = score([["flaky", "flaky"], ["flaky", "real"], ["real", "real"], ["real", "real"], ["real", "flaky"]]);
    expect(s.n).toBe(5);
    expect(s.accuracy).toBeCloseTo(0.6);
    expect(s.flaky).toMatchObject({ precision: 0.5, recall: 0.5, support: 2 });
    expect(s.real.precision).toBeCloseTo(2 / 3);
    expect(s.real.recall).toBeCloseTo(2 / 3);
    expect(s.macroF1).toBeCloseTo((0.5 + 2 / 3) / 2);
    expect(s.confusion).toEqual({ "flaky->flaky": 1, "flaky->real": 1, "real->flaky": 1, "real->real": 2 });
  });

  it("scores zero, not NaN, for a class that is never predicted", () => {
    const s = score([["flaky", "real"], ["real", "real"]]);
    expect(s.flaky).toMatchObject({ precision: 0, recall: 0, f1: 0 });
    expect(Number.isNaN(s.macroF1)).toBe(false);
  });
});

describe("split", () => {
  it("is fixed per run, keeps every job of a run together, and holds out about a third", () => {
    const first = new Set(Array.from({ length: 3000 }, (_, i) => `o/r#${i}`));
    expect(splitOf("o/r", 42, first)).toBe(splitOf("o/r", 42, first));
    const splits = Array.from({ length: 3000 }, (_, i) => splitOf("o/r", i, first));
    const held = splits.filter((s) => s === "heldout").length / splits.length;
    expect(held).toBeGreaterThan(0.28);
    expect(held).toBeLessThan(0.39);
  });

  it("puts every run outside the first collection in heldout2, and the committed list holds the 129 first runs", () => {
    expect(splitOf("o/r", 3001, new Set(["o/r#1"]))).toBe("heldout2");
    const round1 = loadRound1();
    expect(round1.size).toBe(129);
    expect([...round1].every((k) => /^[\w.-]+\/[\w.-]+#\d+$/.test(k))).toBe(true);
  });

  it("needs --heldout-once for either held-out split", () => {
    expect(parseSplit([], undefined)).toBe("dev");
    expect(() => parseSplit(["--split", "heldout2"], "heldout2")).toThrow(/once/);
    expect(parseSplit(["--split", "heldout2", "--heldout-once"], "heldout2")).toBe("heldout2");
    expect(() => parseSplit([], "test")).toThrow(/must be one of/);
  });
});

describe("evaluate", () => {
  const job = (jobId: number, repo: string, label: "flaky" | "real", lines: string[]): JobExcerpt => ({
    repo, runId: jobId, workflow: "CI", headSha: "s", createdAt: "", jobName: `j${jobId}`, jobId, attempt: 1,
    failedSteps: [], label, outcomes: [], excerpt: excerpt(lines),
  });
  it("scores overall and per repository, keeping each decision's evidence", () => {
    const jobs = [
      job(1, "a/x", "flaky", ["Error: read ECONNRESET"]),
      job(2, "a/x", "real", ["AssertionError: boom"]),
      job(3, "b/y", "flaky", ["FAIL test.ts"]),
    ];
    const r = evaluate(jobs, (e) => classifyByRules(e.excerpt));
    expect(r.overall.accuracy).toBeCloseTo(2 / 3);
    expect(Object.keys(r.byRepo)).toEqual(["a/x", "b/y"]);
    expect(r.byRepo["a/x"]!.accuracy).toBe(1);
    expect(r.decisions[0]).toMatchObject({ predicted: "flaky", rule: "network", evidence: "L90: Error: read ECONNRESET" });
  });

  it("refuses the held-out split unless it is confirmed as the single Gate 1 run", () => {
    expect(parseEvalArgs([])).toEqual({ split: "dev", excerpts: "data/excerpts", showErrors: 0, model: "gemini-2.5-flash-lite" });
    expect(() => parseEvalArgs(["--split", "heldout"])).toThrow(/once/);
    expect(parseEvalArgs(["--split", "heldout", "--heldout-once"]).split).toBe("heldout");
    expect(() => parseEvalArgs(["--split", "test"])).toThrow(/must be one of/);
  });
});

describe("bootstrapDiff", () => {
  const truth: ("flaky" | "real")[] = ["flaky", "flaky", "real", "real", "flaky", "real", "real", "flaky"];
  const groups = [[0, 1], [2, 3], [4, 5], [6, 7]];
  it("is zero for identical methods and reproducible with a seed", () => {
    const a = truth.map((t): ["flaky" | "real", "flaky" | "real"] => [t, "real"]);
    expect(bootstrapDiff(a, a, groups, 200)).toEqual({ low: 0, high: 0, atLeastMargin: 0 });
    const perfect = truth.map((t): ["flaky" | "real", "flaky" | "real"] => [t, t]);
    const r1 = bootstrapDiff(a, perfect, groups, 200);
    expect(r1).toEqual(bootstrapDiff(a, perfect, groups, 200));
    expect(r1.low).toBeGreaterThan(0);
    expect(r1.atLeastMargin).toBeGreaterThan(0.9); // resamples of all-real runs tie, so not exactly 1
  });
});
