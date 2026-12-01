import { describe, expect, it } from "vitest";
import type { LabelledJob } from "../src/collect/labels.js";
import { jobsInSplit, type Split } from "../src/eval/metrics.js";
import { freezeList, HELDOUT2_MIN, missing, splitStatus } from "../src/eval/status.js";

const job = (runId: number, jobId: number, label: "flaky" | "real", repo = "o/r"): LabelledJob => ({
  repo, runId, workflow: "CI", headSha: "s", createdAt: "", jobName: `j${jobId}`, jobId, attempt: 1,
  failedSteps: [], label, outcomes: [],
});

describe("heldout2 status", () => {
  it("counts jobs, runs and labels per split, and only jobs with an excerpt as scorable", () => {
    const labels = [job(1, 10, "flaky"), job(1, 11, "real"), job(2, 20, "real", "a/b"), job(3, 30, "flaky")];
    const split = (j: LabelledJob): Split => (j.runId === 3 ? "dev" : "heldout2");
    const s = splitStatus(labels, (j) => j.jobId !== 11, split);
    expect(s.heldout2.labelled).toEqual({ jobs: 3, runs: 2, flaky: 1, real: 2 });
    expect(s.heldout2.scorable).toEqual({ jobs: 2, runs: 2, flaky: 1, real: 1 });
    expect(Object.keys(s.heldout2.byRepo)).toEqual(["a/b", "o/r"]);
    expect(s.dev.scorable.jobs).toBe(1);
    expect(s.heldout.labelled.jobs).toBe(0);
  });

  it("writes the frozen list as sorted, unique ids with a header, and limits heldout2 to it", () => {
    const labels = [job(2, 20, "real", "a/b"), job(1, 10, "flaky"), job(1, 10, "flaky")];
    const text = freezeList(labels, "2026-12-01");
    expect(text.split("\n").filter((l) => !l.startsWith("#"))).toEqual(["a/b#2#20", "o/r#1#10", ""]);
    expect(text).toContain("frozen 2026-12-01");
    const frozen = new Set(text.split("\n").filter((l) => l && !l.startsWith("#")));
    const later = job(9, 90, "flaky");
    expect(jobsInSplit([...labels, later], "heldout2", frozen, new Set()).map((j) => j.jobId)).toEqual([20, 10, 10]);
    expect(jobsInSplit([later], "heldout2", null, new Set()).map((j) => j.jobId)).toEqual([90]); // not frozen yet
    expect(jobsInSplit([later], "dev", frozen, new Set())).toEqual([]);
  });

  it("uses the minimums fixed in the validation plan and lists what is still missing", () => {
    expect(HELDOUT2_MIN).toEqual({ jobs: 300, runs: 100, perLabel: 60 });
    expect(missing({ jobs: 300, runs: 100, flaky: 60, real: 240 })).toEqual([]);
    expect(missing({ jobs: 61, runs: 20, flaky: 40, real: 21 })).toEqual([
      "239 more jobs (61 of 300)", "80 more runs (20 of 100)", "20 more flaky (40 of 60)", "39 more real (21 of 60)",
    ]);
  });
});
