import { describe, expect, it } from "vitest";
import type { Snapshot } from "../src/babysitter/inbox/store.ts";
import { baseFixedSinceFailure, staleBaseOverlap, type BaseFreshnessReader } from "../src/babysitter/base-freshness.ts";
import { failedConclusions } from "../src/babysitter/wait.ts";

const head = "a".repeat(40);
const tested = "c".repeat(40);
const signal = new AbortController().signal;

function snapshot(conclusion = "success"): Snapshot {
  return {
    repository: "acme/app", number: 12,
    pr: { number: 12, state: "open", draft: false, head: { sha: head, ref: "fix" }, base: { sha: "d".repeat(40), ref: "main" } },
    generation: 1, handled: 0, dirtyAt: 1, nextAt: 0, status: "ready", lease: null, leaseUntil: 0,
    attempts: 0, hydrated: true, refresh: false, feedbackRefresh: false, comments: {}, reviews: {}, reviewComments: {}, statuses: {}, threads: [], reasons: [],
    checks: { "check_run:1": { id: 1, name: "test", head_sha: head, status: "completed", conclusion, app: { id: 5 }, html_url: "https://github.com/acme/app/actions/runs/77/job/1" } },
  };
}

function reader(responses: { files?: string[][]; compare?: { ahead: number; files?: unknown[] }; activity?: unknown; baseFailures?: string[]; basePasses?: string[] }): BaseFreshnessReader & { paths: string[] } {
  const paths: string[] = [];
  return {
    paths,
    async rest(path) {
      paths.push(path);
      if (path.includes("/files?")) return (responses.files ?? []).map(([filename, previous_filename]) => ({ filename, previous_filename }));
      if (path.includes("/check-runs?")) return [
        ...(responses.basePasses ?? ["test"]).map(name => ({ name, conclusion: "success" })),
        ...(responses.baseFailures ?? []).map(name => ({ name, conclusion: "failure" })),
      ];
      return [];
    },
    async page(path) {
      paths.push(path);
      if (path.endsWith("/actions/runs/77")) return { created_at: "2026-10-18T10:00:00Z" };
      if (path.includes("/activity?")) return responses.activity ?? [
        { timestamp: "2026-10-18T09:59:00Z", after: "e".repeat(40) },
        { timestamp: "2026-10-18T09:58:00Z", after: tested },
      ];
      if (path.includes("/compare/")) {
        return responses.compare && { ahead_by: responses.compare.ahead, files: path.includes("page=2") ? undefined : responses.compare.files?.map(file => typeof file === "string" ? { filename: file } : file) };
      }
      return undefined;
    },
  };
}

const live = { head: { sha: head }, base: { ref: "main" } };

describe("Babysitter base freshness", () => {
  it.each([true, false])("uses the newest matching fork PR run instead of newer unrelated runs (activity available: %s)", async (activityAvailable) => {
    const fork = snapshot();
    fork.pr = { ...fork.pr!, head: { ...fork.pr!.head!, repo: { full_name: "contributor/app" } } };
    fork.checks = {
      "check_run:1": { id: 1, name: "test", head_sha: head, status: "completed", conclusion: "success", started_at: "2026-10-17T10:00:00Z", app: { id: 5 }, html_url: "https://github.com/acme/app/actions/runs/70/job/1" },
      "check_run:2": { id: 2, name: "test", head_sha: head, status: "completed", conclusion: "success", started_at: "2026-10-18T10:00:00Z", app: { id: 5 }, html_url: "https://github.com/acme/app/actions/runs/77/job/2" },
      "check_run:3": { id: 3, name: "test", head_sha: head, status: "completed", conclusion: "success", started_at: "2026-10-19T10:00:00Z", app: { id: 5 }, html_url: "https://github.com/acme/app/actions/runs/78/job/3" },
      "check_run:4": { id: 4, name: "test", head_sha: head, status: "completed", conclusion: "success", started_at: "2026-10-20T10:00:00Z", app: { id: 5 }, html_url: "https://github.com/acme/app/actions/runs/79/job/4" },
    };
    const base = reader({ files: [["src/a.ts"]], compare: { ahead: 1, files: ["src/b.ts"] }, activity: activityAvailable ? undefined : [] });
    const read: BaseFreshnessReader = {
      rest: base.rest,
      async page(path, s) {
        if (path.endsWith("/actions/runs/77")) return { event: "pull_request", pull_requests: [], head_sha: head, head_branch: "fix", head_repository: { full_name: "contributor/app" }, created_at: "2026-10-18T10:00:00Z" };
        if (path.endsWith("/actions/runs/78")) return { event: "push", pull_requests: [], created_at: "2026-10-16T10:00:00Z" };
        if (path.endsWith("/actions/runs/79")) return { event: "pull_request", pull_requests: [], head_sha: head, head_branch: "other", head_repository: { full_name: "contributor/app" }, created_at: "2026-10-20T10:00:00Z" };
        if (path.endsWith("/actions/runs/70")) throw new Error("the older run must not be read");
        return await base.page(path, s);
      },
    };
    expect(await staleBaseOverlap(read, fork, live, signal)).toEqual(activityAvailable ? [] : ["src/a.ts"]);
    expect(base.paths.includes(`repos/acme/app/compare/${tested}...main?per_page=1`)).toBe(activityAvailable);
  });

  it("returns the files that both the PR and the base changed after the checks ran", async () => {
    const read = reader({ files: [["src/a.ts", null as unknown as string], ["src/b.ts", "src/old-b.ts"]], compare: { ahead: 2, files: ["src/old-b.ts", "README.md", null] } });
    expect(await staleBaseOverlap(read, snapshot(), live, signal)).toEqual(["src/old-b.ts"]);
    expect(read.paths).toContain(`repos/acme/app/compare/${tested}...main?per_page=1`);
  });

  it("finds no overlap when the base did not move", async () => {
    expect(await staleBaseOverlap(reader({ files: [["src/a.ts"]], compare: { ahead: 0, files: [] } }), snapshot(), live, signal)).toEqual([]);
  });

  it("finds no overlap when the head already contains the base tip", async () => {
    const read = reader({ files: [["src/a.ts"]] });
    const originalPage = read.page;
    read.page = async (path, requestSignal) => path === `repos/acme/app/compare/main...${head}?per_page=1&page=2` ? { ahead_by: 1, behind_by: 0 } : originalPage(path, requestSignal);
    const noRun = snapshot();
    noRun.checks["check_run:1"]!.html_url = "https://example.test/external";
    expect(await staleBaseOverlap(read, noRun, live, signal)).toEqual([]);
    expect(read.paths.some(path => path.includes("/files?"))).toBe(false);
  });

  it("treats a missing run or a truncated comparison as overlap", async () => {
    const noRun = snapshot();
    noRun.checks["check_run:1"]!.html_url = "https://example.test/external";
    expect(await staleBaseOverlap(reader({ files: [["src/a.ts"]] }), noRun, live, signal)).toEqual(["src/a.ts"]);
    const truncated = Array.from({ length: 300 }, (_, index) => `file-${index}`);
    expect(await staleBaseOverlap(reader({ files: [["src/a.ts"]], compare: { ahead: 1, files: truncated } }), snapshot(), live, signal)).toEqual(["src/a.ts"]);
  });

  it.each([100, 299])("compares every file of a base that changed %i files", async (count) => {
    const files = Array.from({ length: count }, (_, index) => `file-${index}`);
    expect(await staleBaseOverlap(reader({ files: [["src/a.ts"]], compare: { ahead: 1, files } }), snapshot(), live, signal)).toEqual([]);
    expect(await staleBaseOverlap(reader({ files: [["src/a.ts"], [files.at(-1)!]], compare: { ahead: 1, files } }), snapshot(), live, signal)).toEqual([files.at(-1)]);
  });

  it("treats an empty pull-request metadata array as ambiguous", async () => {
    const read = reader({ files: [["src/a.ts"]] });
    const originalPage = read.page;
    read.page = async (path, requestSignal) => {
      if (path.endsWith("/actions/runs/77")) return { created_at: "2026-10-18T10:00:00Z", pull_requests: [] };
      return originalPage(path, requestSignal);
    };
    expect(await staleBaseOverlap(read, snapshot(), live, signal)).toEqual(["src/a.ts"]);
    expect(read.paths.some((path) => path.includes("/activity?"))).toBe(false);
  });

  it("asks GitHub for the smallest compare page that holds the fields it reads", async () => {
    const overlap = reader({ files: [["src/a.ts"]], compare: { ahead: 1, files: ["src/a.ts"] } });
    expect(await staleBaseOverlap(overlap, snapshot(), live, signal)).toEqual(["src/a.ts"]);
    expect(overlap.paths.filter(path => path.includes("/compare/"))).toEqual([`repos/acme/app/compare/main...${head}?per_page=1&page=2`, `repos/acme/app/compare/${tested}...main?per_page=1`]);
    const fixed = reader({ compare: { ahead: 3, files: ["src/a.ts"] } });
    expect(await baseFixedSinceFailure(fixed, snapshot("failure"), failedConclusions, signal)).toBe(3);
    expect(fixed.paths.filter(path => path.includes("/compare/"))).toEqual([`repos/acme/app/compare/${tested}...main?per_page=1&page=2`]);
  });

  it("retests failed checks only after the base moved and passes again", async () => {
    expect(await baseFixedSinceFailure(reader({ compare: { ahead: 3 } }), snapshot("failure"), failedConclusions, signal)).toBe(3);
    expect(await baseFixedSinceFailure(reader({ compare: { ahead: 0 } }), snapshot("failure"), failedConclusions, signal)).toBeUndefined();
    expect(await baseFixedSinceFailure(reader({ compare: { ahead: 3 }, baseFailures: ["test"] }), snapshot("failure"), failedConclusions, signal)).toBeUndefined();
    expect(await baseFixedSinceFailure(reader({ compare: { ahead: 3 }, baseFailures: ["release"] }), snapshot("failure"), failedConclusions, signal)).toBe(3);
    expect(await baseFixedSinceFailure(reader({ compare: { ahead: 3 } }), snapshot("success"), failedConclusions, signal)).toBeUndefined();
  });

  it("does not retest a failed check that has no passing result on the base", async () => {
    expect(await baseFixedSinceFailure(reader({ compare: { ahead: 3 }, basePasses: [] }), snapshot("failure"), failedConclusions, signal)).toBeUndefined();
    expect(await baseFixedSinceFailure(reader({ compare: { ahead: 3 }, basePasses: ["lint"] }), snapshot("failure"), failedConclusions, signal)).toBeUndefined();
  });
});
