import { describe, expect, it } from "vitest";
import { formatVerdict, GATE1, gateVerdict } from "../src/eval/gate.js";
import type { Scores } from "../src/eval/metrics.js";

// Only the fields the gate reads matter; the rest are filler.
const s = (macroF1: number, flakyPrecision: number): Scores => ({
  n: 10, accuracy: 0, macroF1,
  flaky: { precision: flakyPrecision, recall: 0, f1: 0, support: 0 },
  real: { precision: 0, recall: 0, f1: 0, support: 0 },
  confusion: { "flaky->flaky": 0, "flaky->real": 0, "real->flaky": 0, "real->real": 0 },
});

describe("Gate 1 verdict", () => {
  it("uses the thresholds fixed in the validation plan", () => {
    expect(GATE1).toEqual({ minLead: 0.1, minVerified: 0.95 });
  });

  it("passes only when all four conditions hold, counting the exact thresholds as met", () => {
    const v = gateVerdict(s(0.7, 0.8), s(0.6, 0.8), 0.95, 0.001); // 0.7 - 0.6 is 0.0999... in floating point
    expect(v.checks.map((c) => c.pass)).toEqual([true, true, true, true]);
    expect(v.pass).toBe(true);
  });

  it("fails on any single condition and says which", () => {
    const base = [s(0.75, 0.8), s(0.6, 0.8), 0.97, 0.02] as const;
    const fails = (ai: Scores, rules: Scores, verified: number, low: number) =>
      gateVerdict(ai, rules, verified, low).checks.filter((c) => !c.pass).map((c) => c.name);
    expect(fails(...base)).toEqual([]);
    expect(fails(s(0.69, 0.8), base[1], base[2], base[3])).toEqual(["macro-F1 lead over keyword rules"]);
    expect(fails(s(0.75, 0.79), base[1], base[2], base[3])).toEqual(["flaky precision no lower than keyword rules"]);
    expect(fails(base[0], base[1], 0.949, base[3])).toEqual(["quoted lines found in the log"]);
    expect(fails(base[0], base[1], base[2], 0)).toEqual(["bootstrap 95% interval of the lead above 0"]);
  });

  it("reproduces the first held-out result as not passed", () => {
    // 2026-11-28: macro-F1 0.659 vs 0.659, flaky precision 0.714 vs 0.818, 97.3% verified, interval from -0.159.
    const v = gateVerdict(s(0.659, 0.714), s(0.659, 0.818), 0.973, -0.159);
    expect(v.pass).toBe(false);
    expect(v.checks.map((c) => c.pass)).toEqual([false, false, true, false]);
    expect(formatVerdict("v3 on heldout", v).split("\n")[0]).toBe("Gate 1 for v3 on heldout: NOT PASSED");
  });
});
