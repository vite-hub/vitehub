import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, rm, readFile, symlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGitHubHost } from "../src/github/index.ts";
import { defineAgent } from "@vite-hub/agent";
import { babysitter } from "../src/babysitter.ts";
import { installGitHubPullRequestWorkspace } from "../src/github/install.ts";
import { createPullRequestWorkspaces, providerSessionDecision, workspaceDecision, type PullRequestWorkspaceEntry, type PullRequestWorkspaceRecord } from "../src/babysitter/pr-workspaces.ts";
import { gitAsTest as git, tempDir } from "./support/git.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

async function recordEntry(workspaces: ReturnType<typeof createPullRequestWorkspaces>, number: number, record: Partial<PullRequestWorkspaceRecord> = {}, file?: string) {
  const entry = await workspaces.acquire("acme/app", number);
  await mkdir(entry.work, { recursive: true });
  if (file !== undefined) await writeFile(join(entry.work, "file"), file);
  await entry.record({ head: "a".repeat(40), ok: true, ...record });
  await entry.release();
}

async function fixture() {
  const root = await tempDir("vitehub-pr-workspaces-");
  const base = join(root, "base.git");
  const fork = join(root, "fork.git");
  const source = join(root, "source");
  await mkdir(source);
  await git(root, "init", "--bare", base);
  await git(root, "init", "--bare", fork);
  await git(source, "init", "-b", "main");
  await writeFile(join(source, ".gitignore"), "node_modules\n");
  await writeFile(join(source, "file"), "base");
  await git(source, "add", ".");
  await git(source, "commit", "-m", "base");
  await git(source, "push", base, "HEAD:refs/heads/main");
  await git(source, "checkout", "-b", "fix");
  await writeFile(join(source, "file"), "pr");
  await git(source, "commit", "-am", "pr");
  await git(source, "push", fork, "HEAD:refs/heads/fix");
  const config = join(root, "gitconfig");
  await writeFile(config, "");
  await git(root, "config", "--file", config, `url.file://${base}.insteadOf`, "https://github.com/acme/app.git");
  await git(root, "config", "--file", config, `url.file://${fork}.insteadOf`, "https://github.com/contributor/app.git");
  vi.stubEnv("GIT_CONFIG_GLOBAL", config);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_ALLOW_PROTOCOL", "file");
  const github = createGitHubHost({ credentials: () => ({ token: "test-token" }) });
  const workspaces = createPullRequestWorkspaces({ root: join(root, "data", "pr-workspaces") });
  const pass = async (head: string, work: (entry: PullRequestWorkspaceEntry, push: (target: string) => Promise<string>) => Promise<Partial<PullRequestWorkspaceRecord> | void>, record = true, baseSha?: string) => {
    const entry = await workspaces.acquire("acme/app", 12);
    try {
      const plan = workspaceDecision(entry.previous, head, entry.existed);
      const { result, left } = await github.withPullRequestCheckout({ repository: "acme/app", number: 12, baseSha, headSha: head, headRepository: "contributor/app", headRef: "fix" }, async (prepared) => {
        await mkdir(entry.work, { recursive: true });
        const result = await prepared.prepareWorkspace(entry.work, { reuse: plan.reuse, reason: plan.reason });
        expect(await git(entry.work, "rev-parse", "HEAD")).toBe(head);
        return { result, left: await work(entry, target => prepared.push(target)) };
      }, { persistent: { checkout: entry.checkout, work: entry.work } });
      if (record) await entry.record({ head, ok: true, ...left });
      if (!result) throw new Error("Expected a kept workspace result.");
      return { ...result, entry };
    } finally {
      await entry.release();
    }
  };
  const install = async (work: string) => {
    await mkdir(join(work, "node_modules", "dep"), { recursive: true });
    await writeFile(join(work, "node_modules", "dep", "index.js"), "kept");
    await writeFile(join(work, ".git", "vitehub-install.json"), JSON.stringify({ status: "installed" }));
    await mkdir(join(work, ".git", "vitehub-install-home", "store"), { recursive: true });
    await writeFile(join(work, ".git", "vitehub-install-home", "store", "package"), "cached");
  };
  const foreignPush = async (content: string) => {
    await writeFile(join(source, "file"), content);
    await git(source, "commit", "-am", content);
    await git(source, "push", "--force", fork, "HEAD:refs/heads/fix");
    return await git(source, "rev-parse", "HEAD");
  };
  return { root, base, source, fork, workspaces, pass, install, foreignPush, head: await git(source, "rev-parse", "HEAD") };
}

describe("Babysitter PR workspaces", () => {
  it("keeps the workspace, its dependencies and the host clone on the head the previous pass pushed", async () => {
    const f = await fixture();
    const first = await f.pass(f.head, async (entry, push) => {
      await f.install(entry.work);
      await writeFile(join(entry.work, "file"), "repaired");
      await git(entry.work, "commit", "-am", "repair");
      return { head: await push(entry.work) };
    });
    expect([first.reused, first.reason]).toEqual([false, "cold"]);
    const pushed = await git(f.root, "--git-dir", f.fork, "rev-parse", "refs/heads/fix");
    expect(pushed).not.toBe(f.head);
    await writeFile(join(first.entry.checkout, ".git", "clone-marker"), "");
    const second = await f.pass(pushed, async (entry) => {
      expect(await readFile(join(entry.work, "node_modules", "dep", "index.js"), "utf8")).toBe("kept");
      expect(JSON.parse(await readFile(join(entry.work, ".git", "vitehub-install.json"), "utf8")).status).toBe("installed");
      expect(await readFile(join(entry.work, "file"), "utf8")).toBe("repaired");
    });
    expect([second.reused, second.reason]).toEqual([true, "warm"]);
    expect(existsSync(join(second.entry.checkout, ".git", "clone-marker"))).toBe(true);
    const third = await f.pass(pushed, async () => {});
    expect([third.reused, third.reason]).toEqual([true, "warm"]);
  });

  it("clears a stale clone and failed work without following links outside either checkout", async () => {
    const f = await fixture();
    const { entry } = await f.pass(f.head, async () => ({ ok: false }));
    await rm(join(entry.checkout, ".git"), { recursive: true });
    const outside = join(f.root, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "keep"), "safe");
    for (const directory of [entry.checkout, entry.work]) {
      await symlink(outside, join(directory, "-rf"));
      await mkdir(join(directory, "old files"));
      await symlink(outside, join(directory, "old files", "link"));
    }
    const next = await f.pass(f.head, async () => {});
    expect(next.reason).toBe("failed-pass");
    for (const directory of [entry.checkout, entry.work]) {
      expect(await readdir(directory)).not.toContain("-rf");
      expect(existsSync(join(directory, "old files"))).toBe(false);
      expect(await readFile(join(directory, "file"), "utf8")).toBe("pr");
    }
    expect(await readFile(join(outside, "keep"), "utf8")).toBe("safe");
  });

  it("includes the new review base in a warm checkout of an unchanged fork head", async () => {
    const f = await fixture();
    await f.pass(f.head, async () => {});
    await git(f.source, "checkout", "main");
    await git(f.source, "commit", "--allow-empty", "-m", "advance base");
    await git(f.source, "push", f.base, "main");
    const base = await git(f.source, "rev-parse", "HEAD");
    const next = await f.pass(f.head, async (entry) => {
      expect(await git(entry.work, "diff", "--name-only", `${base}...${f.head}`)).toBe("file");
    }, true, base);
    expect(next.reused).toBe(true);
  });

  it("resets the workspace on a head that someone else pushed but keeps the package store", async () => {
    const f = await fixture();
    await f.pass(f.head, async entry => { await f.install(entry.work); });
    const foreign = await f.foreignPush("bot merge");
    const next = await f.pass(foreign, async (entry) => {
      expect(existsSync(join(entry.work, "node_modules"))).toBe(false);
      expect(existsSync(join(entry.work, ".git", "vitehub-install.json"))).toBe(false);
      expect(await readFile(join(entry.work, "file"), "utf8")).toBe("bot merge");
      expect(await readFile(join(entry.work, ".git", "vitehub-install-home", "store", "package"), "utf8")).toBe("cached");
    });
    expect([next.reused, next.reason]).toEqual([false, "foreign-head"]);
  });

  it("resets the workspace after a failed pass and after a pass that never recorded its result", async () => {
    const f = await fixture();
    await f.pass(f.head, async entry => { await f.install(entry.work); return { ok: false }; });
    const failed = await f.pass(f.head, async entry => { expect(existsSync(join(entry.work, "node_modules"))).toBe(false); });
    expect([failed.reused, failed.reason]).toEqual([false, "failed-pass"]);
    await f.pass(f.head, async entry => { await f.install(entry.work); });
    await f.pass(f.head, async entry => {
      await writeFile(join(entry.work, "node_modules", "dep", "index.js"), "incomplete");
    }, false);
    const crashed = await f.pass(f.head, async entry => { expect(existsSync(join(entry.work, "node_modules"))).toBe(false); });
    expect([crashed.reused, crashed.reason]).toEqual([false, "failed-pass"]);
  });

  it("resets a dirty tree and drops everything a pass left in .git", async () => {
    const f = await fixture();
    await f.pass(f.head, async (entry) => {
      await f.install(entry.work);
      await writeFile(join(entry.work, "file"), "uncommitted");
      await git(entry.work, "config", "credential.helper", "leak");
      await mkdir(join(entry.work, ".git", "hooks"), { recursive: true });
      await writeFile(join(entry.work, ".git", "hooks", "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    });
    const next = await f.pass(f.head, async (entry) => {
      expect(await readFile(join(entry.work, "file"), "utf8")).toBe("pr");
      expect(existsSync(join(entry.work, "node_modules"))).toBe(false);
      expect(existsSync(join(entry.work, ".git", "hooks", "pre-commit"))).toBe(false);
      expect(await readFile(join(entry.work, ".git", "config"), "utf8")).not.toContain("leak");
    });
    expect([next.reused, next.reason]).toEqual([false, "dirty"]);
  });

  it("removes terminal, unknown, idle and over-budget entries but keeps one a pass holds", async () => {
    let now = Date.now();
    const root = await tempDir("vitehub-pr-workspaces-sweep-");
    const workspaces = createPullRequestWorkspaces({ root, idleDays: 1, budgetGb: 0, minFreePercent: 0, now: () => now });
    for (const number of [1, 2, 3, 4]) await recordEntry(workspaces, number, {}, "x");
    const held = await workspaces.acquire("acme/app", 4);
    now += 2 * 24 * 60 * 60_000;
    const status = async (_repository: string, number: number) => number === 1 ? "terminal" as const : number === 2 ? "unknown" as const : "open" as const;
    const result = await workspaces.sweep(status);
    expect(result.removed.map(entry => [entry.name, entry.reason]).sort()).toEqual([["acme+app+1", "terminal"], ["acme+app+2", "unknown"], ["acme+app+3", "idle"]]);
    expect(existsSync(join(root, "acme+app+4", "work", "file"))).toBe(true);
    await held.release();
    now -= 2 * 24 * 60 * 60_000;
    expect((await workspaces.sweep(status)).removed).toEqual([{ name: "acme+app+4", reason: "budget" }]);
  });

  it("deletes every provider session that no pass can continue, and a finished PR's last one", async () => {
    const root = await tempDir("vitehub-pr-workspaces-sessions-");
    const deleted: string[] = [];
    const workspaces = createPullRequestWorkspaces({ root, resumeThreads: true, deleteSession: async (repository, number, session) => {
      deleted.push(`${repository}#${number}:${session}`);
    } });
    const pass = (result: Omit<PullRequestWorkspaceRecord, "head" | "ok">) => recordEntry(workspaces, 7, result);
    await pass({ resumable: true, session: "run-1" });
    expect(deleted).toEqual([]);
    await pass({ resumable: true, session: "run-1" });
    expect(deleted).toEqual([]);
    await pass({ resumable: false, session: "run-2" });
    expect(deleted).toEqual(["acme/app#7:run-1", "acme/app#7:run-2"]);
    await pass({ resumable: true, session: "run-3" });

    deleted.length = 0;
    await workspaces.sweep(async () => "terminal");
    expect(deleted).toEqual(["acme/app#7:run-3"]);
  });

  it("continues the provider thread only after a warm pass that pushed or waited on the same base and release", () => {
    const previous = { head: "a", base: "b", ok: true, resumable: true, release: "1", session: "run-1" };
    expect(providerSessionDecision(previous, "warm", { base: "b", release: "1" })).toEqual({ resume: true, reason: "resumed" });
    expect(providerSessionDecision(previous, "dirty", { base: "b", release: "1" })).toEqual({ resume: false, reason: "workspace-dirty" });
    expect(providerSessionDecision({ ...previous, resumable: false }, "warm", { base: "b", release: "1" })).toEqual({ resume: false, reason: "unfinished-pass" });
    expect(providerSessionDecision(previous, "warm", { base: "c", release: "1" })).toEqual({ resume: false, reason: "base-moved" });
    expect(providerSessionDecision(previous, "warm", { base: "b", release: "2" })).toEqual({ resume: false, reason: "new-release" });
  });

  it("refreshes the base tip in the same session unless the PR changed base or needs a merge", () => {
    const previous = { head: "a", base: "b", baseBranch: "main", ok: true, resumable: true, session: "run-1" };
    expect(providerSessionDecision(previous, "warm", { base: "c", baseBranch: "main" }).resume).toBe(true);
    expect(providerSessionDecision(previous, "warm", { base: "c", baseBranch: "main", conflicting: true }).resume).toBe(false);
    expect(providerSessionDecision(previous, "warm", { base: "b", baseBranch: "other" }).resume).toBe(false);
    expect(providerSessionDecision(previous, "warm", { baseBranch: "main" }).resume).toBe(false);
  });

  it("starts a new thread when the repair model changes in a warm workspace", () => {
    const previous = { head: "a", base: "b", ok: true, resumable: true, session: "run-1", model: "regular" };
    expect(providerSessionDecision(previous, "warm", { base: "b", model: "retry" })).toEqual({ resume: false, reason: "model-changed" });
    expect(providerSessionDecision(previous, "warm", { base: "b", model: "regular" }).resume).toBe(true);
  });

  it("validates warmWorkspaces", () => {
    expect(() => defineAgent({ extends: babysitter, options: { warmWorkspaces: { resumeThreads: true, budgetGb: 10 } } })).not.toThrow();
    for (const warmWorkspaces of [{ budgetGb: -1 }, { resumeThreads: "yes" }, { minFreePercent: 101 }, { minFreeGb: -1 }, { unknown: 1 }]) {
      expect(() => defineAgent({ extends: babysitter, options: { warmWorkspaces: warmWorkspaces as never } })).toThrow(/warmWorkspaces must be/);
    }
  });

  it("skips disk usage on doomed over-budget, cached and low-disk entries while preserving LRU eviction", async () => {
    let now = 1_700_000_000_000;
    const root = await tempDir("vitehub-pr-workspaces-du-");
    const bin = join(root, "bin");
    const duLog = join(root, "du.log");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "du"), "#!/bin/sh\nprintf '%s\\n' \"$4\" >> \"$DU_LOG\"\nprintf '1048576\\t%s\\n' \"$4\"\n");
    await chmod(join(bin, "du"), 0o755);
    vi.stubEnv("PATH", `${bin}:${process.env.PATH ?? ""}`);
    vi.stubEnv("DU_LOG", duLog);

    const pool = join(root, "pool");
    const workspaces = createPullRequestWorkspaces({ root: pool, budgetGb: 2, minFreePercent: 0, idleDays: 7, now: () => now });
    for (let number = 1; number <= 8; number++) {
      now += 1000;
      await recordEntry(workspaces, number, {}, "x");
    }
    now += 1000;
    const first = await workspaces.sweep(async () => "open");
    expect(first.kept).toBe(2);
    expect(first.keptBytes).toBe(2 * 1024 ** 3);
    expect(first.removed).toEqual([1, 2, 3, 4, 5, 6].map(number => ({ name: `acme+app+${number}`, reason: "budget" })));
    const measured = (await readFile(duLog, "utf8")).trim().split("\n").map(line => basename(line)).sort();
    expect(measured).toEqual(["acme+app+5", "acme+app+6", "acme+app+7", "acme+app+8"]);

    await writeFile(duLog, "");
    const second = await workspaces.sweep(async () => "open");
    expect(second).toEqual({ removed: [], kept: 2, keptBytes: 2 * 1024 ** 3 });
    expect(await readFile(duLog, "utf8")).toBe("");

    const lowDiskPool = join(root, "low-disk");
    const deleted: string[] = [];
    const lowDiskWorkspaces = createPullRequestWorkspaces({
      root: lowDiskPool,
      budgetGb: 60,
      minFreePercent: 100,
      now: () => now,
      deleteSession: async (repository, number, session) => { deleted.push(`${repository}#${number}:${session}`); },
    });
    for (const number of [1, 2, 3]) {
      now += 1000;
      await recordEntry(lowDiskWorkspaces, number, { head: "b".repeat(40), resumable: true, session: `run-${number}` });
    }
    const lowDiskResult = await lowDiskWorkspaces.sweep(async () => "open");
    expect(lowDiskResult).toEqual({
      removed: [1, 2, 3].map(number => ({ name: `acme+app+${number}`, reason: "low-disk" })),
      kept: 0,
      keptBytes: 0,
    });
    expect(deleted).toEqual(["acme/app#1:run-1", "acme/app#2:run-2", "acme/app#3:run-3"]);
    expect(await readFile(duLog, "utf8")).toBe("");
  });

  it("leaves an unused checkout cold when a pass runs elsewhere", async () => {
    const pool = createPullRequestWorkspaces({ root: await tempDir("vitehub-unused-checkout-") });
    const first = await pool.acquire("acme/app", 1);
    expect(existsSync(first.work)).toBe(false);
    await first.record({ head: "head", ok: false });
    await first.release();
    const next = await pool.acquire("acme/app", 1);
    expect(workspaceDecision(next.previous, "head", next.existed).reason).toBe("cold");
    await next.release();
  });

  it("honors the larger explicit free space reserve", async () => {
    const root = await tempDir("vitehub-absolute-reserve-");
    for (const options of [{ minFreeGb: Number.MAX_SAFE_INTEGER, minFreePercent: 0 }, { minFreeGb: 0, minFreePercent: 100 }]) {
      const pool = createPullRequestWorkspaces({ root, ...options });
      await recordEntry(pool, 1);
      expect((await pool.sweep(async () => "open")).removed).toEqual([{ name: "acme+app+1", reason: "low-disk" }]);
    }
  });

  it("cleans up a terminal session even if another status lookup fails", async () => {
    const root = await tempDir("vitehub-pr-workspaces-error-");
    const deleteSession = vi.fn(async () => {});
    const pool = createPullRequestWorkspaces({ root, deleteSession });
    for (const number of [1, 2]) await recordEntry(pool, number, { head: "a", resumable: true, session: `run-${number}` });
    let signalReady!: () => void;
    const ready = new Promise<void>(resolve => { signalReady = resolve; });
    await expect(pool.sweep(async (_repository, number) => {
      if (number === 1) {
        signalReady();
        return "terminal";
      }
      await ready;
      throw new Error("status failed");
    })).rejects.toThrow("status failed");
    expect(deleteSession).toHaveBeenCalledWith("acme/app", 1, "run-1");
    expect((await readdir(root)).filter(name => name.startsWith(".trash-") || name === "acme+app+1")).toEqual([]);
  });

  it.each([0, 100])("skips a workspace refreshed during eviction with minFreePercent %i", async (minFreePercent) => {
    let now = Date.now();
    const root = await tempDir("vitehub-pr-workspaces-refresh-");
    const pool = createPullRequestWorkspaces({ root, budgetGb: 0, minFreePercent, now: () => now });
    const pass = () => recordEntry(pool, 1, { head: "a" });
    await pass();
    const result = await pool.sweep(async () => {
      now++;
      await pass();
      return "open";
    });
    expect(result.removed).toEqual([]);
    expect(existsSync(join(root, "acme+app+1", "state.json"))).toBe(true);
    expect((await pool.sweep(async () => "open")).removed).toHaveLength(1);
  });

  it("preserves cross-process locks, refreshes idle state under lock, and bounds sweep concurrency", async () => {
    let now = 1_700_000_000_000;
    const root = await tempDir("vitehub-pr-workspaces-locks-");
    const workspaces = createPullRequestWorkspaces({ root, idleDays: 1, budgetGb: 60, minFreePercent: 0, now: () => now });
    for (let number = 1; number <= 12; number++) await recordEntry(workspaces, number, { head: "c".repeat(40) }, "x");
    await mkdir(join(root, ".trash-acme+app+99-old"), { recursive: true });
    await writeFile(join(root, ".trash-acme+app+99-old", "leftover"), "x");
    await writeFile(join(root, "acme+app+1", "lock"), String(process.ppid));
    await writeFile(join(root, "acme+app+2", "lock"), String(process.pid));

    let inFlight = 0;
    let peak = 0;
    let refreshedIdle = false;
    now += 2 * 24 * 60 * 60_000;
    const result = await workspaces.sweep(async (_repository, number) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise(resolve => setTimeout(resolve, 10));
      if (number === 3 && !refreshedIdle) {
        refreshedIdle = true;
        await recordEntry(workspaces, 3, { head: "c".repeat(40) });
      }
      inFlight--;
      return number === 2 ? "terminal" : "open";
    });
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(8);
    expect(existsSync(join(root, ".trash-acme+app+99-old"))).toBe(false);
    expect(existsSync(join(root, "acme+app+1", "work", "file"))).toBe(true);
    expect(existsSync(join(root, "acme+app+2"))).toBe(false);
    expect(existsSync(join(root, "acme+app+3", "work", "file"))).toBe(true);
    expect(result.removed.some(entry => entry.name === "acme+app+2" && entry.reason === "terminal")).toBe(true);
    expect(result.removed.some(entry => entry.name === "acme+app+3")).toBe(false);
    expect(result.kept).toBe(1);

    await expect(workspaces.sweep(async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    const recovered = await workspaces.sweep(async () => "open");
    expect(recovered.kept).toBe(1);
  });
});

describe("install store bound", () => {
  const budgetGb = 0.0001;
  const open = async () => "open" as const;
  const setup = async () => {
    const base = await tempDir("vitehub-store-cap-");
    const store = join(base, "pnpm-store");
    const root = join(base, "pr-workspaces");
    let clock = 1_000_000;
    const workspaces = createPullRequestWorkspaces({ root, store, budgetGb, now: () => clock });
    const fill = async (kilobytes: number) => {
      await mkdir(join(store, "files"), { recursive: true });
      await writeFile(join(store, "files", "package"), Buffer.alloc(kilobytes * 1024, 1));
    };
    const install = async (run?: () => Promise<void>) => {
      const target = await mkdtemp(join(base, "target-"));
      await mkdir(join(target, ".git"));
      await writeFile(join(target, "package.json"), "{}");
      await writeFile(join(target, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
      await installGitHubPullRequestWorkspace(target, undefined, async ({ cwd }) => {
        await run?.();
        await mkdir(join(cwd, "node_modules"));
      }, { store });
    };
    return { base, store, root, workspaces, fill, install, advance: (ms: number) => { clock += ms; } };
  };

  it("removes a store over the bound while no install runs, and leaves no trash", async () => {
    const { base, store, root, workspaces, fill } = await setup();
    await fill(64);
    const result = await workspaces.sweep(open);
    expect(result.store).toMatchObject({ measured: true, removed: true });
    expect(existsSync(store)).toBe(false);
    expect((await readdir(root)).filter(name => name.startsWith(".trash-"))).toEqual([]);
    await rm(base, { recursive: true, force: true });
  });

  it("keeps the store under a running install and removes it once the install ends", async () => {
    const { base, store, workspaces, fill, install } = await setup();
    await fill(64);
    let finish!: () => void;
    let started!: () => void;
    const hasStarted = new Promise<void>(resolve => started = resolve);
    const running = install(() => { started(); return new Promise<void>(resolve => finish = resolve); });
    await hasStarted;
    const during = await workspaces.sweep(open);
    expect(during.store).toMatchObject({ removed: false });
    expect(existsSync(join(store, "files", "package"))).toBe(true);
    finish();
    await running;
    const after = await workspaces.sweep(open);
    expect(after.store).toMatchObject({ measured: false, removed: true });
    expect(existsSync(store)).toBe(false);
    await rm(base, { recursive: true, force: true });
  });

  it("drops a small store without a walk when the disk has less free space than the bound", async () => {
    const base = await tempDir("vitehub-store-low-disk-");
    const store = join(base, "pnpm-store");
    const workspaces = createPullRequestWorkspaces({ root: join(base, "pr-workspaces"), store, budgetGb: 1e9 });
    await mkdir(join(store, "files"), { recursive: true });
    await writeFile(join(store, "files", "package"), "x");
    const result = await workspaces.sweep(open);
    expect(result.store).toEqual({ bytes: 0, measured: false, removed: true });
    expect(existsSync(store)).toBe(false);
    await rm(base, { recursive: true, force: true });
  });

  it("finishes the delete of a store that a crash left in the trash", async () => {
    const { base, root, workspaces } = await setup();
    const leftover = join(root, ".trash-store-crashed");
    await mkdir(join(leftover, "files"), { recursive: true });
    await writeFile(join(leftover, "files", "package"), "x");
    const result = await workspaces.sweep(open);
    expect(existsSync(leftover)).toBe(false);
    expect(result.store).toEqual({ bytes: 0, measured: false, removed: false });
    await rm(base, { recursive: true, force: true });
  });

  it("sweeps without a store", async () => {
    const { base, workspaces } = await setup();
    expect((await workspaces.sweep(open)).store).toEqual({ bytes: 0, measured: false, removed: false });
    await rm(base, { recursive: true, force: true });
  });

  it("walks the store once, then again only after an install has finished and 15 minutes have passed", async () => {
    const { base, store, workspaces, fill, install, advance } = await setup();
    await fill(4);
    const walks: boolean[] = [];
    for (let sweep = 0; sweep < 4; sweep++) {
      walks.push((await workspaces.sweep(open)).store!.measured);
      advance(5 * 60_000);
    }
    expect(walks).toEqual([true, false, false, false]);
    expect(existsSync(store)).toBe(true);
    await install();
    expect((await workspaces.sweep(open)).store!.measured).toBe(true);
    await install();
    advance(60_000);
    expect((await workspaces.sweep(open)).store!.measured).toBe(false);
    await rm(base, { recursive: true, force: true });
  });
});
