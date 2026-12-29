import { describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import { isFailedBaseRun, mainRepairWorkerContext, repairBaseBranch, type BabysitterMainRepair, type MainRepairGitHub } from "../src/babysitter/main-repair.ts";
import { tempDir } from "./support/git.ts";
import { createTestBabysitterRuntime } from "./support/inbox.ts";

const repository = "acme/app";
const tip = "a".repeat(40);
const older = "b".repeat(40);
const prefix = "repair-main-";
const repairAuthor = "repair-bot[bot]";
const now = Date.parse("2026-11-13T12:00:00Z");

interface Run { id: number; name: string; head_sha: string; status: string; conclusion: string | null; created_at: string; html_url: string }
const run = (id: number, name: string, head: string, conclusion: string | null, created = "2026-11-13T11:00:00Z"): Run => ({
  id, name, head_sha: head, status: conclusion === null ? "in_progress" : "completed", conclusion, created_at: created, html_url: `https://github.com/${repository}/actions/runs/${id}`,
});
const pull = (number: number, ref: string, mergedAt?: string, owner = repository) => ({
  number, merged_at: mergedAt ?? null, head: { ref, repo: { full_name: owner } },
  title: `fix: repair main after ${ref.slice(prefix.length)}`, user: { login: repairAuthor },
});

function fakeGitHub(state: {
  runs?: Run[];
  jobs?: Record<number, { name: string; status: string; conclusion: string | null; started_at: string; html_url?: string }[]>;
  openPulls?: ReturnType<typeof pull>[];
  closedPulls?: ReturnType<typeof pull>[];
  branches?: string[];
}) {
  const writes: { path: string; body?: Record<string, unknown>; method?: string }[] = [];
  const github: MainRepairGitHub = {
    async read(path, query = {}) {
      if (path === `repos/${repository}`) return { default_branch: "main" };
      if (path === `repos/${repository}/branches/main`) return { name: "main", commit: { sha: tip, commit: { tree: { sha: "t".repeat(40) } } } };
      if (path === `repos/${repository}/actions/runs`) {
        const runs = (state.runs ?? []).filter(item => (query.head_sha === undefined || item.head_sha === query.head_sha)
          && (query.status === undefined || item.status === query.status));
        return { total_count: runs.length, workflow_runs: runs };
      }
      const jobs = /actions\/runs\/(\d+)\/jobs$/.exec(path);
      if (jobs) return { jobs: state.jobs?.[Number(jobs[1])] ?? [] };
      if (path === `repos/${repository}/pulls`) {
        const pulls = query.state === "open" ? state.openPulls ?? [] : state.closedPulls ?? [];
        const perPage = Number(query.per_page ?? 30);
        const start = (Number(query.page ?? 1) - 1) * perPage;
        return pulls.slice(start, start + perPage);
      }
      const ref = /git\/ref\/heads\/(.+)$/.exec(path);
      if (ref) return state.branches?.includes(ref[1]!) ? { ref: `refs/heads/${ref[1]}` } : undefined;
      throw new Error(`Unexpected read ${path}`);
    },
    async write(path, body, method = "POST") {
      writes.push({ path, body, ...method === "POST" ? {} : { method } });
      if (path.endsWith("/git/commits")) return { sha: "e".repeat(40) };
      if (path.endsWith("/git/refs")) return { ref: body?.ref };
      if (path.endsWith("/pulls")) return { number: 77 };
      return {};
    },
  };
  return { github, writes };
}

const mainRepair: BabysitterMainRepair = { workflows: ["ci", "pkg.pr.new"] };

async function check(state: Parameters<typeof fakeGitHub>[0], options: Partial<BabysitterMainRepair> = {}) {
  const { github, writes } = fakeGitHub(state);
  const event = vi.fn();
  const outcome = await repairBaseBranch(github, { repository, branchPrefix: prefix, repairAuthor, mainRepair: { ...mainRepair, ...options }, now, event });
  return { outcome, writes, event };
}

describe("Babysitter main repair", () => {
  it("opens a repair PR with an empty commit when a watched workflow fails on the tip", async () => {
    const { outcome, writes, event } = await check({
      runs: [run(1, "ci", tip, "failure"), run(2, "docs", tip, "failure")],
      jobs: { 1: [{ name: "test", status: "completed", conclusion: "failure", started_at: "2026-11-13T11:00:00Z", html_url: "https://example.test/job/9" }, { name: "lint", status: "completed", conclusion: "success", started_at: "2026-11-13T11:00:00Z" }] },
    });
    expect(outcome).toEqual({ state: "opened", head: tip, red: tip, branch: `${prefix}aaaaaaaa`, pullRequest: 77, jobs: ["test"] });
    expect(writes.map(write => write.path)).toEqual([`repos/${repository}/git/commits`, `repos/${repository}/git/refs`, `repos/${repository}/pulls`]);
    expect(writes[0]!.body).toEqual({ message: "chore: start main repair for aaaaaaaa", tree: "t".repeat(40), parents: [tip] });
    expect(writes[1]!.body).toEqual({ ref: `refs/heads/${prefix}aaaaaaaa`, sha: "e".repeat(40) });
    expect(writes[2]!.body).toMatchObject({ title: "fix: repair main after aaaaaaaa", head: `${prefix}aaaaaaaa`, base: "main" });
    expect(writes[2]!.body?.body).toContain("- [test](https://example.test/job/9)");
    expect(writes[2]!.body?.body).not.toContain("lint");
    expect(event).toHaveBeenCalledWith("babysitter.main_repair.opened", expect.objectContaining({ repository, pull_request: 77, jobs: ["test"] }));
  });

  it("waits while the tip's runs are running and reports green once they pass", async () => {
    expect((await check({ runs: [run(1, "ci", tip, null)] })).outcome).toEqual({ state: "waiting", head: tip, reason: "ci-running" });
    expect((await check({ runs: [] })).outcome).toEqual({ state: "waiting", head: tip, reason: "no-ci-run" });
    const green = await check({ runs: [run(1, "ci", tip, "success"), run(2, "pkg.pr.new", tip, "success")] });
    expect(green.outcome).toEqual({ state: "green", head: tip });
    expect(green.writes).toEqual([]);
    expect(green.event).toHaveBeenCalledWith("babysitter.main_repair.green", { repository, head: tip });
  });

  it("closes a repair PR that is still open once the default branch is green", async () => {
    const { outcome, writes } = await check({
      runs: [run(1, "ci", tip, "success"), run(2, "pkg.pr.new", tip, "success")],
      openPulls: [
        pull(40, `${prefix}bbbbbbbb`), pull(41, "feature"), pull(42, `${prefix}sidebar`),
        { ...pull(43, `${prefix}12345678`), user: { login: "maintainer" } },
        { ...pull(44, `${prefix}23456789`), title: "fix: update the sidebar" },
      ],
    });
    expect(outcome).toEqual({ state: "green", head: tip, closed: [40] });
    expect(writes).toEqual([
      { path: `repos/${repository}/issues/40/comments`, body: { body: expect.stringContaining(`main is green at ${tip}`) } },
      { path: `repos/${repository}/pulls/40`, body: { state: "closed" }, method: "PATCH" },
    ]);
  });

  it("keeps the repair PR open until every watched workflow passes on the tip", async () => {
    const { writes } = await check({
      runs: [run(1, "ci", tip, "success"), run(2, "pkg.pr.new", older, "success", "2026-11-13T10:00:00Z")],
      openPulls: [pull(40, `${prefix}bbbbbbbb`)],
    });
    expect(writes).toEqual([]);
  });

  it("keeps the repair PR open when the tip's watched run was cancelled", async () => {
    const { outcome, writes } = await check({
      runs: [run(1, "ci", tip, "cancelled"), run(2, "ci", older, "success", "2026-11-13T10:00:00Z")],
      openPulls: [pull(40, `${prefix}bbbbbbbb`)],
    });
    expect(outcome).toEqual({ state: "green", head: tip });
    expect(writes).toEqual([]);
  });

  it("falls back to the newest finished run of each workflow after the last merged repair", async () => {
    const runs = [run(3, "ci", tip, null), run(2, "ci", older, "failure", "2026-11-13T10:00:00Z"), run(1, "ci", older, "success", "2026-11-13T09:00:00Z")];
    const opened = await check({ runs, closedPulls: [pull(5, `${prefix}cccccccc`, "2026-11-13T08:00:00Z")] });
    expect(opened.outcome).toMatchObject({ state: "opened", red: older, branch: `${prefix}bbbbbbbb` });
    const repaired = await check({ runs, closedPulls: [pull(5, `${prefix}cccccccc`, "2026-11-13T10:30:00Z")] });
    expect(repaired.outcome).toEqual({ state: "waiting", head: tip, reason: "ci-running" });
    const passed = await check({ runs: [run(4, "ci", older, "success", "2026-11-13T10:30:00Z"), ...runs.slice(1)] });
    expect(passed.outcome).toEqual({ state: "waiting", head: tip, reason: "no-ci-run" });
    const cancelled = await check({ runs: [run(4, "ci", older, "cancelled", "2026-11-13T10:30:00Z"), ...runs.slice(1)] });
    expect(cancelled.outcome).toMatchObject({ state: "opened", red: older });
  });

  it("keeps one repair PR open at a time and never reopens a red commit's branch", async () => {
    const runs = [run(1, "ci", tip, "failure")];
    const open = await check({ runs, openPulls: [pull(9, "feature"), pull(10, `${prefix}11111111`)] });
    expect(open.outcome).toEqual({ state: "repair-open", head: tip, pullRequest: 10 });
    expect(open.writes).toEqual([]);
    const fork = await check({ runs, openPulls: [pull(11, `${prefix}11111111`, undefined, "someone/app")] });
    expect(fork.outcome).toMatchObject({ state: "opened" });
    const features = Array.from({ length: 100 }, (_, index) => pull(100 + index, `feature-${index}`));
    const later = await check({ runs, openPulls: [...features, pull(300, `${prefix}22222222`)] });
    expect(later.outcome).toEqual({ state: "repair-open", head: tip, pullRequest: 300 });
    expect(later.writes).toEqual([]);
    const attempted = await check({ runs, branches: [`${prefix}aaaaaaaa`], closedPulls: [pull(77, `${prefix}aaaaaaaa`)] });
    expect(attempted.outcome).toEqual({ state: "already-attempted", head: tip, red: tip, branch: `${prefix}aaaaaaaa` });
    expect(attempted.writes).toEqual([]);
  });

  it.each([undefined, "2026-11-13T11:30:00Z"])("does not recreate closed or merged repair PRs even if their branch was deleted (%s)", async (mergedAt) => {
    const result = await check({ runs: [run(1, "ci", tip, "failure")], closedPulls: [pull(77, `${prefix}aaaaaaaa`, mergedAt)] });
    expect(result.outcome.state).toBe("already-attempted");
    expect(result.writes).toEqual([]);
  });

  it("authorizes inherited failures for verified repair branches even with an unchanged initial tree", () => {
    const input = { enabled: true, repository, sourceRepository: repository, branch: `${prefix}aaaaaaaa`, prefix, base: "main", defaultBranch: "main" };
    expect(mainRepairWorkerContext(input)).toContain("initial tree equals the base tree");
    for (const changed of [{ enabled: false }, { sourceRepository: "fork/app" }, { base: "release" }, { branch: "feature" }, { defaultBranch: undefined }]) {
      expect(mainRepairWorkerContext({ ...input, ...changed })).toBe("");
    }
  });

  it.each([false, true])("recovers a failed PR request (ambiguous success: %s)", async (created) => {
    const state = { runs: [run(1, "ci", tip, "failure")], branches: [] as string[], openPulls: [] as ReturnType<typeof pull>[] };
    const { github, writes } = fakeGitHub(state);
    const write = github.write;
    let fail = true;
    github.write = async (path, body) => {
      if (path.endsWith("/git/refs")) state.branches.push(`${prefix}aaaaaaaa`);
      if (path.endsWith("/pulls") && fail) {
        fail = false;
        if (created) state.openPulls.push(pull(77, `${prefix}aaaaaaaa`));
        throw new Error("502 Bad Gateway");
      }
      return write(path, body);
    };
    const options = { repository, branchPrefix: prefix, mainRepair, now };
    await expect(repairBaseBranch(github, options)).rejects.toThrow("502");
    expect(await repairBaseBranch(github, options)).toMatchObject({ state: created ? "repair-open" : "opened", pullRequest: 77 });
    expect(writes.filter(write => write.path.endsWith("/git/refs"))).toHaveLength(1);
    expect(writes.filter(write => write.path.endsWith("/pulls"))).toHaveLength(created ? 0 : 1);
  });

  it("force-cancels watched push runs with a stuck job", async () => {
    const state = {
      runs: [run(1, "ci", older, null), run(2, "pkg.pr.new", older, null), run(3, "docs", older, null), run(4, "ci", tip, "success"), run(5, "pkg.pr.new", tip, "success")],
      jobs: {
        1: [{ name: "test", status: "in_progress", conclusion: null, started_at: "2026-11-13T10:00:00Z" }],
        2: [{ name: "build", status: "in_progress", conclusion: null, started_at: "2026-11-13T11:30:00Z" }],
        3: [{ name: "docs", status: "in_progress", conclusion: null, started_at: "2026-11-13T08:00:00Z" }],
      },
    };
    const cancelled = await check(state);
    expect(cancelled.writes.map(write => write.path)).toEqual([`repos/${repository}/actions/runs/1/force-cancel`]);
    expect(cancelled.event).toHaveBeenCalledWith("babysitter.main_repair.cancelled_stuck", { repository, run: 1, head_sha: older, jobs: ["test"] });
    expect((await check(state, { stuckJobMinutes: 20 })).writes.map(write => write.path)).toEqual([`repos/${repository}/actions/runs/1/force-cancel`, `repos/${repository}/actions/runs/2/force-cancel`]);
    expect((await check(state, { stuckJobMinutes: false })).writes).toEqual([]);
  });

  it("recognizes a failed push run of a watched workflow on the default branch", () => {
    const delivery = (run: Record<string, unknown>, action = "completed") => ({
      action, repository: { full_name: repository, default_branch: "main" },
      workflow_run: { name: "ci", event: "push", head_branch: "main", conclusion: "failure", ...run },
    });
    expect(isFailedBaseRun("workflow_run", delivery({}), ["ci"])).toBe(true);
    expect(isFailedBaseRun("workflow_run", delivery({}, "requested"), ["ci"])).toBe(false);
    expect(isFailedBaseRun("workflow_run", delivery({ conclusion: "success" }), ["ci"])).toBe(false);
    expect(isFailedBaseRun("workflow_run", delivery({ head_branch: "fix" }), ["ci"])).toBe(false);
    expect(isFailedBaseRun("workflow_run", delivery({ event: "pull_request" }), ["ci"])).toBe(false);
    expect(isFailedBaseRun("workflow_run", delivery({ name: "docs" }), ["ci"])).toBe(false);
    expect(isFailedBaseRun("check_suite", delivery({}), ["ci"])).toBe(false);
  });
});

describe("Babysitter main repair in the runtime", () => {
  it("retries a dropped deadline batch and preserves a failure delivered during the read", async () => {
    const other = "acme/other";
    const repositories = [repository, other, "acme/ignored"];
    const { runtime, calls } = await createTestBabysitterRuntime({
      agentOptions: { mainRepairBranchPrefix: prefix, mainRepair: { workflows: ["ci"], repositories: [repository.toUpperCase(), other] } },
      runtime: { repositories, stallMs: 5000 },
    });
    const keys = [repository, other].map(name => `main-repair-next:${name}`);
    const later = Date.now() + 60_000;
    await runtime.inbox.setMetaMany(keys.map(key => [key, later]));
    const tracked: Promise<unknown>[] = [];
    const reconcile = () => runtime.reconcile("test", { track(work) { tracked.push(work); return work } });
    const read = runtime.inbox.metaByKeys.bind(runtime.inbox);
    const batch = vi.spyOn(runtime.inbox, "metaByKeys").mockRejectedValueOnce(new Error("disconnected"));
    await expect(reconcile()).rejects.toThrow("disconnected");
    expect(batch).toHaveBeenCalledWith(keys);
    batch.mockImplementationOnce(async requested => {
      const deadlines = await read(requested);
      await runtime.observeMainRepair("workflow_run", {
        action: "completed", repository: { full_name: repository, default_branch: "main" },
        workflow_run: { name: "ci", event: "push", head_branch: "main", conclusion: "failure" },
      });
      return deadlines;
    });
    await reconcile();
    expect(await runtime.inbox.meta(keys[0])).toBe(0);
    await reconcile();
    await Promise.all(tracked);
    expect(await runtime.inbox.meta(keys[0])).toBeGreaterThan(later);
    expect(await runtime.inbox.meta(keys[1])).toBe(later);
    expect(calls.filter(call => call.path === `/repos/${repository}`)).toHaveLength(1);
  });

  it("skips a removed installation and schedules duplicate entries only once", async () => {
    const removed = "acme/removed";
    let known = [repository, removed, repository];
    const { runtime, calls } = await createTestBabysitterRuntime({
      agentOptions: { mainRepairBranchPrefix: prefix, mainRepair: { workflows: ["ci"] } },
      runtime: { repositories: { source: "installations", current: async () => known, known: () => known, observe: () => false }, stallMs: 5000 },
    });
    vi.spyOn(runtime.inbox, "metaByKeys").mockImplementationOnce(async () => {
      known = [repository];
      return new Map();
    });
    const tracked: Promise<unknown>[] = [];
    await runtime.reconcile("test", { track(work) { tracked.push(work); return work } });
    await Promise.all(tracked);
    expect(await runtime.inbox.meta(`main-repair-next:${removed}`)).toBeUndefined();
    expect(calls.filter(call => call.path === `/repos/${repository}`)).toHaveLength(1);
  });

  it("opens a repair on failure and closes it after CI passes", async () => {
    const root = await tempDir("vitehub-main-repair-");
    let open = false;
    let conclusion = "failure";
    const events = vi.fn();
    const errors = vi.fn();
    const { runtime, calls } = await createTestBabysitterRuntime({
      repository,
      identity: repairAuthor,
      route: request => {
        const path = request.path;
        if (path === `/repos/${repository}`) return { full_name: repository, default_branch: "main" };
        if (path === `/repos/${repository}/branches/main`) return { name: "main", commit: { sha: tip, commit: { tree: { sha: "t".repeat(40) } } } };
        if (path === `/repos/${repository}/actions/runs`) return { total_count: 1, workflow_runs: [run(1, "ci", tip, conclusion)] };
        if (path === `/repos/${repository}/actions/runs/1/jobs`) return { total_count: 1, jobs: [{ name: "test", status: "completed", conclusion: "failure", started_at: "2026-11-13T11:00:00Z" }] };
        if (path === `/repos/${repository}/pulls` && request.method === "GET") return open && request.url.searchParams.get("state") === "open" ? [pull(77, `${prefix}aaaaaaaa`)] : [];
        if (path.startsWith(`/repos/${repository}/git/ref/heads/`)) return undefined;
        if (path === `/repos/${repository}/git/commits`) return { sha: "e".repeat(40) };
        if (path === `/repos/${repository}/git/refs`) return { ref: `refs/heads/${prefix}aaaaaaaa`, object: { sha: "e".repeat(40) } };
        if (path === `/repos/${repository}/pulls`) { open = true; return { number: 77 }; }
        if (path === `/repos/${repository}/issues/77/comments`) return { id: 88 };
        if (path === `/repos/${repository}/pulls/77` && request.method === "PATCH") { open = false; return { number: 77, state: "closed" }; }
        return undefined;
      },
      agentOptions: { status: { comment: false, checkRun: false }, mainRepairBranchPrefix: prefix, mainRepair: { workflows: ["ci"], stuckJobMinutes: false } },
      runtime: { inboxPath: join(root, "inbox.sqlite"), activityAuthors: [repairAuthor], event: events, error: errors, stallMs: undefined },
    });
    const reconcile = async () => {
      const tracked: Promise<unknown>[] = [];
      await runtime.reconcile("test", { track: (work: Promise<unknown>) => { tracked.push(work) } } as Parameters<typeof runtime.reconcile>[1]);
      await Promise.all(tracked);
    };
    const writes = () => calls.filter(call => call.method === "POST" && call.path !== "/graphql").map(call => call.path);

    await reconcile();
    expect(writes()).toEqual([`/repos/${repository}/git/commits`, `/repos/${repository}/git/refs`, `/repos/${repository}/pulls`]);
    expect(events).toHaveBeenCalledWith("babysitter.main_repair.opened", expect.objectContaining({ repository, pull_request: 77 }));
    expect(errors.mock.calls.filter(([name]) => String(name).startsWith("babysitter.main_repair"))).toEqual([]);

    const before = calls.length;
    await reconcile();
    expect(calls.slice(before).some(call => call.path === `/repos/${repository}/branches/main`)).toBe(false);

    const failedRun = { action: "completed", repository: { full_name: repository, default_branch: "main" }, workflow_run: { name: "ci", event: "push", head_branch: "main", conclusion: "failure" } };
    expect(await runtime.observeMainRepair("workflow_run", { ...failedRun, repository: { full_name: "acme/other", default_branch: "main" } })).toBe(false);
    expect(await runtime.observeMainRepair("workflow_run", failedRun)).toBe(true);
    await reconcile();
    expect(events).toHaveBeenCalledWith("babysitter.main_repair.repair_open", expect.objectContaining({ repository, pull_request: 77 }));
    expect(writes()).toHaveLength(3);

    conclusion = "success";
    await runtime.inbox.setMeta(`main-repair-next:${repository}`, 0);
    await reconcile();
    expect(calls).toContainEqual(expect.objectContaining({ method: "PATCH", path: `/repos/${repository}/pulls/77`, body: { state: "closed" } }));
    expect(events).toHaveBeenCalledWith("babysitter.main_repair.green", { repository, head: tip, closed: [77] });
  });
});
