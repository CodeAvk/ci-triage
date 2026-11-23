/**
 * The non-AI baselines the AI classifier has to beat (VALIDATION_PLAN.md, Gate 1).
 *
 * 1. Always "real".
 * 2. Keyword rules: a failure is "flaky" when its excerpt matches a known flaky signature
 *    (network, upstream service, download, runner, timeout), or when the log stops without an error
 *    marker (cut off, usually a lost runner); otherwise "real".
 *
 * The rules were written on 2026-11-23 from common CI failure messages and the categories in the
 * flaky-builds study (arXiv 2602.02307: network 15.8%, dependency resolution 6.3%, API service
 * unavailable 1.2%, ...), before any scores were computed. Changing them after seeing dev results
 * is allowed; changing them after the held-out run is not.
 */
import type { Excerpt, LogLine } from "../logs/trim.js";

export type Label = "flaky" | "real";

export interface Rule {
  name: string;
  pattern: RegExp;
}

export const FLAKY_RULES: Rule[] = [
  {
    name: "network",
    pattern: /ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|socket hang up|could not resolve host|connection (?:reset|refused|timed out)|TLS handshake|temporary failure in name resolution|getaddrinfo|network is unreachable/i,
  },
  {
    name: "upstream service",
    pattern: /\b50[234]\b[^\n]*(?:bad gateway|service unavailable|gateway time-?out)|bad gateway|service unavailable|429 too many requests|rate limit exceeded|secondary rate limit/i,
  },
  {
    name: "download",
    pattern: /\b(?:download(?:ing)?|fetch(?:ing)?)\b[^\n]*\bfailed\b|failed to (?:download|fetch)\b/i,
  },
  {
    name: "runner",
    pattern: /runner has received a shutdown signal|lost communication with the server|the operation was canceled|no space left on device|exit code 137|\bkilled\b|out of memory|\boom\b/i,
  },
  {
    name: "timeout",
    pattern: /timed out|exceeded timeout|timeout of \d+ ?ms|deadline exceeded/i,
  },
];

export interface Decision {
  label: Label;
  rule: string | null; // which rule fired, or null for the default
  evidence: LogLine | null; // the line that matched
}

export function alwaysReal(): Decision {
  return { label: "real", rule: null, evidence: null };
}

export function classifyByRules(ex: Excerpt): Decision {
  if (!ex.hasErrorMarker && ex.totalLines > 0) return { label: "flaky", rule: "log cut off", evidence: ex.lines.at(-1) ?? null };
  for (const rule of FLAKY_RULES) {
    const hit = ex.lines.find((l) => rule.pattern.test(l.text));
    if (hit) return { label: "flaky", rule: rule.name, evidence: hit };
  }
  return { label: "real", rule: null, evidence: null };
}
