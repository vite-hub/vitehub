import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { deferred } from "./fixtures/deferred.ts";
import { createNodeSqliteInboxStorage } from "../src/babysitter/inbox/storage.ts";
import { PullRequestInbox } from "../src/babysitter/inbox/store.ts";
import { createGitHubInstallSlots } from "../src/github/install.ts";
import { localPassAdmission } from "../src/babysitter/placement.ts";
import { createWebhookIntake, createWebhookMonitor } from "../src/babysitter/webhooks.ts";

const repository = "acme/app";
const delivery = (number: number) => ({
  deliveryId: "delivery-" + number, event: "pull_request",
  payload: { repository: { full_name: repository }, action: "opened", pull_request: {
    number, state: "open", user: { login: "author" }, head: { sha: "a", ref: "fix" }, base: { sha: "b", ref: "main" },
  } },
});

test("a failed commit rolls back the PR, retry commits before 202 and a concurrent replay stays deduplicated after restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "babysitter-webhooks-"));
  const path = join(directory, "inbox.sqlite");
  const storage = createNodeSqliteInboxStorage(path);
  const monitor = createWebhookMonitor();
  const afterCommit = vi.fn(async () => {});
  const inbox = new PullRequestInbox({ storage, repositories: [repository] });
  const intake = createWebhookIntake({ inbox, monitor, observe: () => false, afterCommit });
  const entered = deferred<void>();
  const commit = deferred<void>();
  let closed = false;
  try {
    await inbox.get(repository, 1);
    const transaction = storage.transaction;
    storage.transaction = run => transaction(async tx => {
      await run(tx);
      throw new Error("failed commit");
    });
    await expect(intake(delivery(1))).rejects.toThrow("failed commit");
    expect(afterCommit).not.toHaveBeenCalled();
    storage.transaction = transaction;
    expect(await inbox.get(repository, 1)).toBeUndefined();
    storage.transaction = run => transaction(async tx => {
      const result = await run(tx);
      entered.resolve();
      await commit.promise;
      return result;
    });
    const replied = vi.fn();
    const response = intake({ ...delivery(1), routeStartedAt: performance.now() - 230 }).then(res => { replied(); return res; });
    await entered.promise;
    expect(replied).not.toHaveBeenCalled();
    expect(afterCommit).not.toHaveBeenCalled();
    commit.resolve();
    expect((await response).status).toBe(202);
    const burst = await Promise.all(Array.from({ length: 64 }, (_, n) => intake(delivery(n % 32 + 1))));
    expect(burst.every(response => response.status === 202)).toBe(true);
    expect(await inbox.summary()).toHaveLength(32);
    expect(monitor.health()).toMatchObject({ accepted: 65, duplicates: 33, failures: 1, routeSamples: 1 });
    expect(monitor.health().p99Ms.route).toBeGreaterThanOrEqual(230);
    expect(JSON.stringify(monitor.health())).not.toMatch(/acme|delivery-|author|failed commit/);
    await storage.close?.();
    closed = true;
    const restarted = new PullRequestInbox({ path, repositories: [repository] });
    try {
      const replay = createWebhookIntake({ inbox: restarted, monitor, observe: () => false, afterCommit });
      expect(await (await replay(delivery(1))).json()).toMatchObject({ duplicate: true });
      expect((await restarted.get(repository, 1))?.generation).toBe(1);
    } finally { await restarted.close(); }
  } finally {
    commit.resolve();
    if (!closed) await storage.close?.();
    await rm(directory, { recursive: true, force: true });
  }
});

const timing = { route: 10, prepare: 1, transactionWait: 10, update: 30, persist: 5, afterCommit: 1, total: 57 };

test("slow intake and Linux I/O pressure must coincide, with bounded sampling, recovery and no lockout after a failed sample", async () => {
  let now = 0;
  const sample = vi.fn(async () => 0.9);
  const monitor = createWebhookMonitor(sample, () => now);
  for (let i = 0; i < 1100; i++) monitor.record(timing);
  expect(monitor.health()).toMatchObject({ samples: 1000, accepted: 1100, p99Ms: timing });
  expect(sample).not.toHaveBeenCalled();
  const slow = { ...timing, transactionWait: 5010, total: 5057 };
  sample.mockResolvedValueOnce(0.1);
  monitor.record(slow);
  await vi.waitFor(() => expect(monitor.health().ioPressure).toBe(0.1));
  expect(monitor.localPaused()).toBe(false);
  now += 6000;
  for (let i = 0; i < 64; i++) monitor.record(slow);
  await vi.waitFor(() => expect(monitor.localPaused()).toBe(true));
  expect(sample).toHaveBeenCalledTimes(2);
  now += 6000;
  sample.mockRejectedValueOnce(new Error("not available"));
  monitor.record(slow);
  await vi.waitFor(() => expect(monitor.health().sampleFailures).toBe(1));
  expect(monitor.localPaused()).toBe(true);
  now += 24_001;
  expect(monitor.localPaused()).toBe(false);
  sample.mockRejectedValueOnce(new Error("not available"));
  monitor.record(slow);
  await vi.waitFor(() => expect(monitor.health().sampleFailures).toBe(2));
  expect(monitor.localPaused()).toBe(false);
  now += 6000;
  monitor.record(slow);
  await vi.waitFor(() => expect(monitor.localPaused()).toBe(true));
  now += 6000;
  sample.mockResolvedValueOnce(0.05);
  monitor.record(slow);
  await vi.waitFor(() => expect(monitor.localPaused()).toBe(false));
});

test("a burst commits during an install without waiting for I/O sampling, then the next install defers and releases its slot", async () => {
  const io = deferred<number>();
  const sample = vi.fn(() => io.promise);
  let now = 0;
  const monitor = createWebhookMonitor(sample, () => now);
  const inbox = new PullRequestInbox({ path: ":memory:", repositories: [repository] });
  const intake = createWebhookIntake({ inbox, monitor, observe: () => false, afterCommit: async () => {} });
  const slots = createGitHubInstallSlots({ concurrency: 1 });
  const admission = localPassAdmission(slots, monitor.localPaused);
  const release = await admission.initial.acquire();
  const waiting = admission.initial.acquire();
  try {
    const routeStartedAt = performance.now() - 5100;
    const burst = await Promise.all(Array.from({ length: 32 }, (_, n) => intake({ ...delivery(n + 1), routeStartedAt })));
    expect(burst.every(response => response.status === 202)).toBe(true);
    expect(sample).toHaveBeenCalledOnce();
    io.resolve(0.75);
    await vi.waitFor(() => expect(monitor.localPaused()).toBe(true));
  } finally {
    release();
    await inbox.close();
  }
  await expect(waiting).rejects.toMatchObject({ name: "BabysitterPlacementCapacityError" });
  const active = await slots.acquire();
  active();
  now += 30_001;
  const resumed = await admission.initial.acquire();
  resumed();
});
