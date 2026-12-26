import { describe, expect, it, vi } from "vitest";
import type { Snapshot } from "../src/babysitter/inbox/store.ts";
import { baseFixedSinceFailure, staleBaseOverlap, type BaseFreshnessReader } from "../src/babysitter/base-freshness.ts";
import { createCiQueueLimit } from "../src/babysitter/ci-queue.ts";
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

function reader(responses: { files?: string[][]; compare?: { ahead: number; files?: unknown[] }; activity?: unknown; base?: Record<string, string | null>[] }): BaseFreshnessReader & { paths: string[] } {
  const paths: string[] = [];
  return {
    paths,
    async rest(path) {
      paths.push(path);
      if (path.includes("/files?")) return (responses.files ?? []).map(([filename, previous_filename]) => ({ filename, previous_filename }));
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
    graphql: () => async () => ({ data: { repository: { object: { history: { nodes: (responses.base ?? []).map(checks => ({
      statusCheckRollup: { contexts: { nodes: Object.entries(checks).map(([name, conclusion]) => ({ name, conclusion })) } },
    })) } } } } }),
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
      ...base,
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
    const fixed = reader({ compare: { ahead: 3, files: ["src/a.ts"] }, base: [{ test: "SUCCESS" }, { test: "FAILURE" }] });
    expect(await baseFixedSinceFailure(fixed, snapshot("failure"), failedConclusions, signal)).toBe(3);
    expect(fixed.paths.filter(path => path.includes("/compare/"))).toEqual([`repos/acme/app/compare/${tested}...main?per_page=1&page=2`]);
  });

  it.each<[string, number, Record<string, string | null>[], number | undefined]>([
    ["the base failed the check and passes it now", 3, [{ test: "SUCCESS" }, { test: "FAILURE" }], 3],
    ["cancelled, unfinished and missing results sit around the evidence", 3, [{ test: null }, { test: "CANCELLED" }, { test: "SUCCESS" }, {}, { test: "FAILURE" }], 3],
    ["another check fails on the base", 3, [{ test: "SUCCESS", release: "FAILURE" }, { test: "FAILURE" }], 3],
    ["the base did not move", 0, [{ test: "SUCCESS" }, { test: "FAILURE" }], undefined],
    ["the base never failed the check", 3, [{ test: "SUCCESS" }, { test: "SUCCESS" }], undefined],
    ["the base has not finished the check", 3, [{ test: null }, { test: "FAILURE" }], undefined],
    ["the base does not run the check", 3, [{ test: "SKIPPED" }, {}], undefined],
    ["the base fails the check again", 3, [{ test: "FAILURE" }, { test: "SUCCESS" }, { test: "FAILURE" }], undefined],
    ["the PR already ran on the commit that recovered", 1, [{}, { test: "SUCCESS" }, { test: "FAILURE" }], undefined],
  ])("decides a retest when %s", async (_, ahead, base, expected) => {
    expect(await baseFixedSinceFailure(reader({ compare: { ahead }, base }), snapshot("failure"), failedConclusions, signal)).toBe(expected);
  });

  it("recognizes commit statuses alongside check runs", async () => {
    const source = reader({ compare: { ahead: 2 } });
    source.graphql = () => async query => {
      expect(query).toMatch(/StatusContext\s*\{\s*context\s+state\s*\}/);
      const nodes = ["SUCCESS", "FAILURE"].map(state => ({
        statusCheckRollup: { contexts: { nodes: [{ context: "test", state }, { name: "other", conclusion: null }] } },
      }));
      return { data: { repository: { object: { history: { nodes } } } } };
    };
    expect(await baseFixedSinceFailure(source, snapshot("failure"), failedConclusions, signal)).toBe(2);
  });

  it("reserves the last queue slot only once across concurrent reads", async () => {
    const room = createCiQueueLimit(async () => ({ total_count: 19 }), error => { throw error; });
    const admitted = await Promise.all([room("acme/app", 1, signal), room("acme/app", 2, signal)]);
    expect(admitted.filter(Boolean)).toHaveLength(1);
  });

  it("skips further repository reads after the shared queue deadline", async () => {
    const deadline = new AbortController();
    const read = vi.fn(async () => {
      deadline.abort();
      throw new Error("timeout");
    });
    const room = createCiQueueLimit(read, () => {});
    expect(await room("acme/app", 1, signal, true, deadline.signal)).toBe(true);
    expect(await room("acme/library", 2, signal, true, deadline.signal)).toBe(true);
    expect(await room("acme/library", 2, signal)).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("admits all waits on a failed read but limits an empty queue", async () => {
    const read = vi.fn(async (path: string) => {
      if (path.includes("acme/app/")) throw new Error("HTTP 502");
      return { total_count: 0 };
    });
    const room = createCiQueueLimit(read, () => {});
    for (let number = 1; number <= 21; number++) {
      expect(await room("acme/app", number, signal, true)).toBe(true);
      expect(await room("acme/library", number, signal, true)).toBe(number <= 20);
    }
    expect(read).toHaveBeenCalledTimes(2);
  });

  describe("a held place", () => {
    const setup = (total: () => number = () => 19) => {
      let time = Date.parse("2026-12-01T00:00:00Z");
      const spy = vi.spyOn(Date, "now").mockImplementation(() => time);
      const reads: string[] = [];
      const room = createCiQueueLimit(async path => {
        reads.push(path);
        return { total_count: total() };
      }, () => {});
      return { room, reads, advance: (ms: number) => { time += ms; }, restore: () => spy.mockRestore() };
    };

    it("is used by the pass that follows and then given back", async () => {
      const t = setup();
      try {
        expect(await t.room("acme/app", 1, signal, true)).toBe(true);
        expect(await t.room("acme/app", 2, signal, true)).toBe(false);
        expect(await t.room("acme/app", 1, signal)).toBe(true);
        expect(await t.room("acme/app", 1, signal)).toBe(false);
        expect(t.reads).toHaveLength(1);
      } finally { t.restore(); }
    });

    it("keeps one place for a PR whose owner failed, and asks for no second one", async () => {
      const t = setup();
      try {
        expect(await t.room("acme/app", 1, signal, true)).toBe(true);
        expect(await t.room("acme/app", 1, signal, true)).toBe(true);
        expect(await t.room("acme/app", 2, signal, true)).toBe(false);
      } finally { t.restore(); }
    });

    it("is dropped when the minute cache is replaced", async () => {
      let count = 19;
      const t = setup(() => count);
      try {
        expect(await t.room("acme/app", 1, signal, true)).toBe(true);
        expect(await t.room("acme/app", 2, signal, true)).toBe(false);
        t.advance(61_000);
        expect(await t.room("acme/app", 2, signal, true)).toBe(true);
        count = 20;
        t.advance(61_000);
        expect(await t.room("acme/app", 1, signal)).toBe(false);
        expect(t.reads).toHaveLength(3);
      } finally { t.restore(); }
    });
  });

  it("needs one recovered check and no check that still fails on the base", async () => {
    const two = snapshot("failure");
    two.checks["check_run:2"] = { ...two.checks["check_run:1"]!, id: 2, name: "ci" };
    const decide = async (base: Record<string, string | null>[]) => await baseFixedSinceFailure(reader({ compare: { ahead: 3 }, base }), two, failedConclusions, signal);
    expect(await decide([{ test: "SUCCESS", ci: null }, { test: "FAILURE" }])).toBe(3);
    expect(await decide([{ test: "SUCCESS", ci: "FAILURE" }, { test: "FAILURE" }])).toBeUndefined();
  });

  it("does not retest a PR without failed checks", async () => {
    expect(await baseFixedSinceFailure(reader({ compare: { ahead: 3 }, base: [{ test: "SUCCESS" }, { test: "FAILURE" }] }), snapshot("success"), failedConclusions, signal)).toBeUndefined();
  });
});
