/**
 * The Gate 1 pass conditions, as fixed in VALIDATION_PLAN.md ("Second and last test: heldout2",
 * 2026-11-29). Written as code before heldout2 is scored, so the verdict is mechanical and cannot
 * be argued after the numbers are seen.
 */
import type { Scores } from "./metrics.js";

export const GATE1 = {
  minLead: 0.1, // macro-F1 at least 10 points above the keyword rules
  minVerified: 0.95, // share of decisions whose quoted lines are found in the log
} as const;

export interface GateCheck {
  name: string;
  pass: boolean;
  detail: string;
}

export interface GateVerdict {
  pass: boolean;
  checks: GateCheck[];
}

// Scores are ratios of small integers; without a tolerance, 0.7 - 0.6 would miss a lead of 0.1.
const EPS = 1e-9;
const f = (x: number) => x.toFixed(3);

/** All four conditions must hold; each is reported, passed or not. */
export function gateVerdict(
  ai: Scores, rules: Scores, verifiedShare: number, bootstrapLow: number, gate = GATE1,
): GateVerdict {
  const lead = ai.macroF1 - rules.macroF1;
  const checks: GateCheck[] = [
    { name: "macro-F1 lead over keyword rules", pass: lead >= gate.minLead - EPS,
      detail: `${f(ai.macroF1)} vs ${f(rules.macroF1)}: lead ${f(lead)}, needs ${f(gate.minLead)}` },
    { name: "flaky precision no lower than keyword rules", pass: ai.flaky.precision >= rules.flaky.precision - EPS,
      detail: `${f(ai.flaky.precision)} vs ${f(rules.flaky.precision)}` },
    { name: "quoted lines found in the log", pass: verifiedShare >= gate.minVerified - EPS,
      detail: `${(100 * verifiedShare).toFixed(1)}%, needs ${(100 * gate.minVerified).toFixed(0)}%` },
    { name: "bootstrap 95% interval of the lead above 0", pass: bootstrapLow > 0,
      detail: `lower end ${f(bootstrapLow)}` },
  ];
  return { pass: checks.every((c) => c.pass), checks };
}

export function formatVerdict(name: string, v: GateVerdict): string {
  return [`Gate 1 for ${name}: ${v.pass ? "PASSED" : "NOT PASSED"}`,
    ...v.checks.map((c) => `  [${c.pass ? "pass" : "fail"}] ${c.name}: ${c.detail}`)].join("\n");
}
