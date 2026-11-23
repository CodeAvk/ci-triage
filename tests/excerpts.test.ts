import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { excerptFile, fetchExcerpts, readExcerpts, readLabels } from "../src/collect/excerpts.js";
import type { LabelledJob } from "../src/collect/labels.js";
import { GitHub } from "../src/github/client.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "ci-triage-ex-")); dirs.push(d); return d; };

const job = (jobId: number, label: "flaky" | "real" = "flaky"): LabelledJob => ({
  repo: "o/r", runId: 1, workflow: "CI", headSha: "s", createdAt: "2026-11-18T00:00:00Z", jobName: `j${jobId}`,
  jobId, attempt: 1, failedSteps: ["Test"], label, outcomes: ["1:failure", "2:success"],
});

/** Serves job logs by id; 404 for ids in `gone`. Logs redirect to a blob host, like GitHub. */
function fakeLogs(gone: number[] = []) {
  let calls = 0;
  const impl = (async (input: string | URL) => {
    calls++;
    const url = String(input);
    const m = url.match(/\/jobs\/(\d+)\/logs$/);
    if (m) {
      if (gone.includes(Number(m[1]))) return new Response("{}", { status: 404 });
      return new Response(null, { status: 302, headers: { location: `https://blob.example/${m[1]}` } });
    }
    const id = url.split("/").pop();
    return new Response(`2026-11-18T00:00:00Z ##[group]Run npm test\n2026-11-18T00:00:01Z Error: ETIMEDOUT in job ${id}\n` +
      "2026-11-18T00:00:02Z ##[error]Process completed with exit code 1.\n");
  }) as typeof fetch;
  return { impl, calls: () => calls };
}

describe("fetchExcerpts", () => {
  it("stores the label and the trimmed excerpt per job, not the full log, and skips jobs already done", async () => {
    const out = tmp();
    const api = fakeLogs([3]);
    const s = await fetchExcerpts([job(1), job(2, "real"), job(3)], out, new GitHub({ token: "t", fetchImpl: api.impl }), 6000, () => undefined);
    expect(s).toEqual({ fetched: 2, skipped: 0, gone: 1, stopped: null });
    const rec = JSON.parse(readFileSync(excerptFile(out, job(2)), "utf8"));
    expect(rec.label).toBe("real");
    expect(rec.excerpt.failingStep).toBe("npm test");
    expect(rec.excerpt.lines.map((l: { text: string }) => l.text)).toContain("Error: ETIMEDOUT in job 2");
    expect(existsSync(excerptFile(out, job(3)))).toBe(false);

    const before = api.calls();
    const again = await fetchExcerpts([job(1), job(2)], out, new GitHub({ token: "t", fetchImpl: api.impl }), 6000, () => undefined);
    expect(again.skipped).toBe(2);
    expect(api.calls()).toBe(before);
    expect(readExcerpts(out).map((e) => e.jobId)).toEqual([1, 2]);
  });

  it("stops cleanly at the request budget", async () => {
    const s = await fetchExcerpts([job(1), job(2)], tmp(), new GitHub({ token: "t", fetchImpl: fakeLogs().impl, maxRequests: 3 }), 6000, () => undefined);
    expect(s.fetched).toBe(1);
    expect(s.stopped).toMatch(/budget/);
  });
});

describe("readLabels", () => {
  it("reads every repository's JSON lines, and nothing when the folder is missing", () => {
    const dir = tmp();
    mkdirSync(join(dir, "labels"));
    writeFileSync(join(dir, "labels", "a__b.jsonl"), JSON.stringify(job(1)) + "\n" + JSON.stringify(job(2)) + "\n");
    writeFileSync(join(dir, "labels", "a__b.runs"), "1\n");
    expect(readLabels(join(dir, "labels")).map((j) => j.jobId)).toEqual([1, 2]);
    expect(readLabels(join(dir, "nope"))).toEqual([]);
  });
});
