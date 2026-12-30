import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { codexDriver, defineAgent } from "@vite-hub/agent";
import { babysitter } from "../src/babysitter.ts";
import { createBabysitterAdmission } from "../src/babysitter/admission.ts";
import { probeChangedSnapshots } from "../src/babysitter/inbox/snapshot-sync.ts";
import { createNodeSqliteInboxStorage } from "../src/babysitter/inbox/storage.ts";
import { createBabysitterRuntime } from "../src/babysitter/server.ts";
import type { GitHubHost } from "../src/github/index.ts";
import { deferred } from "./fixtures/deferred.ts";
import { tempDir } from "./support/git.ts";
import { createTestBabysitterRuntime, openInbox } from "./support/inbox.ts";

const repository = "acme/app";

it("stops a reconcile whose GitHub read never answers, names the step, and lets the next reconcile run", async () => {
  const root = await tempDir("vitehub-reconcile-stall-");
  let hang = true;
  let answerHungRead!: (value: unknown) => void;
  const events = vi.fn();
  const { runtime, calls } = await createTestBabysitterRuntime({
    repository,
    route: request => {
      if (request.path === `/repos/${repository}/pulls` && request.method === "GET") {
        if (hang) {
          hang = false;
          return new Promise(resolve => { answerHungRead = resolve; });
        }
        return [];
      }
      return undefined;
    },
    runtime: { inboxPath: join(root, "inbox.sqlite"), event: events },
  });
  const reconcile = () => runtime.reconcile("test", { track: async work => await work });

  const stalling = reconcile();
  await vi.waitFor(() => expect(runtime.scheduler()).toMatchObject({ status: "ok", running: { reason: "test", step: "bootstrap", subject: repository } }));
  await expect(stalling).rejects.toMatchObject({ code: "PRESETS_BABYSITTER_RECONCILE_STALLED" });
  expect(runtime.scheduler()).toMatchObject({ status: "stalled", lastStall: { step: "bootstrap", subject: repository, count: 1 } });
  expect(runtime.scheduler().running).toBeUndefined();
  await vi.waitFor(() => expect(events).toHaveBeenCalledWith("babysitter.reconcile.stalled", expect.objectContaining({
    reason: "test", step: "bootstrap", subject: repository, active_owners: [], ready: 0,
  })));

  expect(events).not.toHaveBeenCalledWith("babysitter.reconcile.heartbeat", expect.anything());
  const stalledCalls = calls.length;
  await reconcile();
  expect(events).toHaveBeenCalledWith("babysitter.reconcile.heartbeat", { reason: "test" });
  await reconcile();
  expect(events.mock.calls.filter(([name]) => name === "babysitter.reconcile.heartbeat")).toHaveLength(1);
  expect(calls.slice(stalledCalls).some(call => call.path === "/graphql")).toBe(true);
  expect(runtime.scheduler()).toMatchObject({ status: "ok", lastFinishedAt: expect.any(String), lastStall: { step: "bootstrap", count: 1 } });

  const before = calls.length;
  answerHungRead([]);
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(calls.length).toBe(before);
});

it("counts stalls in a row and reports a loop that finishes no reconcile as silent", async () => {
  const { runtime } = await createTestBabysitterRuntime({ runtime: { admission: () => new Promise(() => {}) } });
  const reconcile = () => runtime.reconcile("test", { track: async work => await work });
  await expect(reconcile()).rejects.toMatchObject({ code: "PRESETS_BABYSITTER_RECONCILE_STALLED" });
  await expect(reconcile()).rejects.toMatchObject({ code: "PRESETS_BABYSITTER_RECONCILE_STALLED" });
  expect(runtime.scheduler()).toMatchObject({ status: "stalled", lastStall: { step: "admission", count: 2 } });

  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => { vi.useRealTimers(); });
  const { runtime: quiet } = await createTestBabysitterRuntime();
  expect(quiet.scheduler()).toEqual({ status: "ok" });
  vi.setSystemTime(Date.now() + 200 + 60_001);
  expect(quiet.scheduler()).toEqual({ status: "silent" });
  expect(quiet.scheduler(false)).toEqual({ status: "ok" });
  await quiet.reconcile("test", { track: async work => await work });
  expect(quiet.scheduler()).toMatchObject({ status: "ok", lastFinishedAt: expect.any(String) });
});

it("takes a fresh built-in admission sample after a stall", async () => {
  const first = deferred<{ reason: string }>();
  const check = vi.fn().mockReturnValueOnce(first.promise).mockReturnValue(undefined);
  const admission = createBabysitterAdmission({ limits: { paused: false }, check });
  const { runtime } = await createTestBabysitterRuntime({ runtime: { admission: signal => admission(undefined, signal) } });
  const reconcile = () => runtime.reconcile("test", { track: async work => await work });
  await expect(reconcile()).rejects.toMatchObject({ code: "PRESETS_BABYSITTER_RECONCILE_STALLED" });
  expect(check).toHaveBeenCalledTimes(1);
  await reconcile();
  expect(check).toHaveBeenCalledTimes(2);
  first.resolve({ reason: "old sample" });
  await first.promise;
  expect(await admission.health()).toMatchObject({ accepting: true });
});

it("rejects without waiting for telemetry and contains a throwing event handler", async () => {
  const summary = deferred<[]>();
  const event = vi.fn((name: string) => {
    if (name === "babysitter.reconcile.stalled") throw new Error("event failed");
  });
  const { runtime } = await createTestBabysitterRuntime({ runtime: { admission: () => new Promise(() => {}), event } });
  const spy = vi.spyOn(runtime.inbox, "summary").mockReturnValue(summary.promise);
  onTestFinished(() => { spy.mockRestore(); });
  await expect(runtime.reconcile("test", { track: async work => await work })).rejects.toMatchObject({ code: "PRESETS_BABYSITTER_RECONCILE_STALLED" });
  expect(spy).toHaveBeenCalledOnce();
  expect(event).not.toHaveBeenCalledWith("babysitter.reconcile.stalled", expect.anything());
  summary.resolve([]);
  await vi.waitFor(() => expect(event).toHaveBeenCalledWith("babysitter.reconcile.stalled", expect.objectContaining({ step: "admission" })));
});

it("keeps a replacement snapshot retry when a stopped probe gets its old response", async () => {
  const { runtime: { inbox } } = await createTestBabysitterRuntime();
  const key = `snapshot-changed:${repository}:1`;
  await inbox.seed(repository, { number: 1, state: "open", head: { sha: "head" } });
  await inbox.setMeta(key, { fingerprint: "old", retryAt: 0 });
  const response = deferred<unknown[]>();
  const read = vi.fn(() => response.promise);
  const controller = new AbortController();
  const probing = probeChangedSnapshots(inbox, read, Date.now(), undefined, [], undefined, undefined, controller.signal);
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
  controller.abort();
  const retry = { fingerprint: "new", retryAt: Date.now() + 120_000 };
  await inbox.setMeta(key, retry);
  response.resolve([{ number: 1, state: "closed", head: { sha: "head" } }]);
  await expect(probing).rejects.toMatchObject({ name: "AbortError" });
  expect(await inbox.meta(key)).toEqual(retry);
  expect(await inbox.meta(`change-fingerprint:${repository}:1`)).toBeUndefined();
  expect((await inbox.get(repository, 1))?.pr?.state).toBe("open");
});

it("does not delete a replacement snapshot retry from a delayed transaction", async () => {
  const storage = createNodeSqliteInboxStorage(":memory:");
  const entered = deferred<void>();
  const resume = deferred<void>();
  let delayNext = false;
  const inbox = openInbox({
    repositories: [repository], filter: {},
    storage: { ...storage, async transaction(run) {
      if (delayNext) {
        delayNext = false;
        entered.resolve();
        await resume.promise;
      }
      return await storage.transaction(run);
    } },
  });
  onTestFinished(() => { resume.resolve(); });
  const key = `snapshot-changed:${repository}:1`;
  await inbox.setMeta(key, { fingerprint: "old", retryAt: 0 });
  const controller = new AbortController();
  delayNext = true;
  const deleting = inbox.deleteMeta(key, controller.signal);
  await entered.promise;
  controller.abort();
  const retry = { fingerprint: "new", retryAt: 0 };
  await inbox.setMeta(key, retry);
  resume.resolve();
  await expect(deleting).rejects.toMatchObject({ name: "AbortError" });
  expect(await inbox.meta(key)).toEqual(retry);
});

it("rejects a stall bound that a timer cannot hold", () => {
  const agent = defineAgent({ name: "babysitter", extends: babysitter, options: { filter: {}, merge: false }, driver: codexDriver({}) });
  const github = { identity: () => "repair-bot", forge: async () => { throw new Error("unused"); } } as unknown as GitHubHost;
  expect(() => createBabysitterRuntime({ agent, github, inboxPath: ":memory:", repositories: [repository], concurrency: 1, activityAuthors: [], stallMs: 0 }))
    .toThrow(expect.objectContaining({ code: "PRESETS_BABYSITTER_OPTION_INVALID" }));
});

it("bootstraps repositories with bounded concurrency and isolates per-repository failures", async () => {
  const repositories = Array.from({ length: 16 }, (_, index) => `acme/repo-${index}`);
  const errors: Array<{ name: string; properties: Record<string, unknown> }> = [];
  const first = deferred<void>();
  let inFlight = 0;
  let maxConcurrent = 0;
  const { runtime } = await createTestBabysitterRuntime({
    route: async (request) => {
      const match = /^\/repos\/(acme\/repo-\d+)\/pulls$/.exec(request.path);
      if (match && request.method === "GET") {
        inFlight++;
        if (inFlight > maxConcurrent) maxConcurrent = inFlight;
        if (match[1] === repositories[0]) await first.promise;
        await new Promise(resolve => setTimeout(resolve, 25));
        inFlight--;
        if (match[1] === "acme/repo-5") throw new Error("temporary bootstrap error");
        return [];
      }
      return undefined;
    },
    runtime: {
      repositories,
      stallMs: 10_000,
      error: (name, _error, properties) => { errors.push({ name, properties }); },
    },
  });
  const later = Date.now() + 600_000;
  for (const key of ["idle-wait-sweep-next", "snapshot-reconcile-next", "change-detect-next", "deliveries-prune-next"]) {
    await runtime.inbox.setMeta(key, later);
  }
  const reconcile = runtime.reconcile("test", { track: async work => await work });
  try {
    await vi.waitFor(() => {
      expect(maxConcurrent).toBeGreaterThan(1);
      expect(runtime.scheduler().running?.subject).toBe(repositories[0]);
    }, { timeout: 8_000 });
  } finally {
    first.resolve();
    await reconcile;
  }
  expect(maxConcurrent).toBeGreaterThan(1);
  expect(maxConcurrent).toBeLessThanOrEqual(8);
  expect(errors).toEqual([expect.objectContaining({ name: "babysitter.bootstrap.failed", properties: { repository: "acme/repo-5" } })]);
  const completed = (await runtime.inbox.metaEntries("bootstrap-rest-v1:")).filter(([key]) => !key.endsWith(":next")).map(([key]) => key);
  expect(completed).toHaveLength(15);
  expect(completed).not.toContain("bootstrap-rest-v1:acme/repo-5");
}, 15_000);
