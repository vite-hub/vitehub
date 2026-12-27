import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { renameSync } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, rename, rm, statfs, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { mapWithLimit } from "@vite-hub/internal/concurrency";
import { invariantError } from "@vite-hub/internal/invariant";
import { installStoreActivity } from "../github/install.ts";
import { hasRuntimeType, isRuntimeRecord } from "../internal/runtime-type.ts";
import { removeTree } from "../internal/remove-tree.ts";

const exec = promisify(execFile);

/** Keep one workspace per open PR between passes. See `BabysitterOptions.warmWorkspaces`. */
export interface BabysitterWarmWorkspaces {
  /**
   * Continue the previous pass's provider thread when this pass starts in a warm workspace on the
   * same base branch, release and model, after a pass that pushed or recorded a wait. Defaults to `false`.
   */
  resumeThreads?: boolean;
  /**
   * Disk the kept workspaces may use, in GiB. Least recently used entries go first. Defaults to 60.
   * A quarter of it also bounds the shared install store: over that, the whole store is removed
   * between installs and the next installs refill it.
   */
  budgetGb?: number;
  /** Days without a pass after which a PR's workspace is removed. Defaults to 7. */
  idleDays?: number;
  /** Free space, in percent of the filesystem, below which least recently used entries go. Defaults to 15. */
  minFreePercent?: number;
  /** Free space in GiB. Replaces the default 15% reserve. When both are set, keep the larger reserve. */
  minFreeGb?: number;
  /** Minutes between sweeps of terminal, idle and over-budget entries. `0` sweeps only at startup. Defaults to 60. */
  sweepMinutes?: number;
}

/** What a pass left in its PR workspace. The next pass decides from it whether to keep the tree. */
export interface PullRequestWorkspaceRecord {
  /** The head the workspace holds: the pass's push, or the head it started on. */
  head: string;
  /** The base commit the pass started on. */
  base?: string;
  baseBranch?: string;
  snapshot?: Record<string, string>;
  /** The pass finished without an error, so its tree and installed dependencies are complete. */
  ok: boolean;
  /** The pass pushed or recorded a wait, so its provider thread may continue. */
  resumable?: boolean;
  release?: string;
  model?: string;
  /** The provider thread suffix the pass ran in. */
  session?: string;
  outcome?: string;
}

interface StoredRecord extends PullRequestWorkspaceRecord {
  version: 1;
  repository: string;
  number: number;
  at: number;
  bytes?: number;
  bytesAt?: number;
}

export interface PullRequestWorkspaceEntry {
  /** The trusted host clone. */
  checkout: string;
  /** The provider workspace, used as `driver.cwd`. */
  work: string;
  /** Whether a provider workspace existed before this pass. */
  existed: boolean;
  previous?: PullRequestWorkspaceRecord;
  record(result: PullRequestWorkspaceRecord): Promise<void>;
  release(): Promise<void>;
}

export type PullRequestWorkspaceStatus = "open" | "terminal" | "unknown";

export interface PullRequestWorkspaces {
  root: string;
  resumeThreads: boolean;
  sweepMs: number;
  /** Locks the PR's entry for one pass. A pass that ends without `record()` leaves a failed record. */
  acquire(repository: string, number: number, signal?: AbortSignal): Promise<PullRequestWorkspaceEntry>;
  /** Removes terminal, unknown and idle entries, then least recently used ones while over budget or low on disk. */
  sweep(status: (repository: string, number: number) => Promise<PullRequestWorkspaceStatus>): Promise<{ removed: { name: string; reason: string }[]; keptBytes: number; kept: number; store?: { bytes: number; measured: boolean; removed: boolean } }>;
}

const GiB = 1024 ** 3;
const DAY = 24 * 60 * 60_000;
const sweepInspectConcurrency = 8;
const sweepIoConcurrency = 4;
const storeMeasureMs = 15 * 60_000;

/** Validates `warmWorkspaces`. */
export function validWarmWorkspaces(value: unknown): value is boolean | BabysitterWarmWorkspaces {
  if (hasRuntimeType(value, "boolean")) return true;
  if (!isRuntimeRecord(value)) return false;
  const nonNegative = (key: string) => value[key] === undefined || (hasRuntimeType(value[key], "number") && Number.isFinite(value[key]) && value[key] >= 0);
  return Object.keys(value).every(key => ["resumeThreads", "budgetGb", "idleDays", "minFreeGb", "minFreePercent", "sweepMinutes"].includes(key))
    && (value.resumeThreads === undefined || hasRuntimeType(value.resumeThreads, "boolean"))
    && ["budgetGb", "idleDays", "minFreeGb", "minFreePercent", "sweepMinutes"].every(nonNegative)
    && (value.minFreePercent === undefined || (value.minFreePercent as number) <= 100);
}

function entryName(repository: string, number: number): string {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !Number.isSafeInteger(number) || number < 1) {
    throw invariantError("the Babysitter inbox claims only pull requests of owner/name repositories")
  }
  return `${repository.toLowerCase().replace("/", "+")}+${number}`;
}
const entryPattern = /^[\w.-]+\+[\w.-]+\+\d+$/;

/**
 * Whether a pass may keep the tree the previous pass left: only after a pass that finished, on the
 * head this pass starts from (its own push or an unchanged head). Preparation still resets a dirty tree.
 */
export function workspaceDecision(previous: PullRequestWorkspaceRecord | undefined, head: string, existed: boolean = previous !== undefined): { reuse: boolean; reason: string } {
  if (!existed) return { reuse: false, reason: "cold" };
  if (!previous) return { reuse: false, reason: "missing-metadata" };
  if (previous.ok !== true) return { reuse: false, reason: "failed-pass" };
  if (previous.head !== head) return { reuse: false, reason: "foreign-head" };
  return { reuse: true, reason: "warm" };
}

/**
 * Whether a pass continues the previous pass's provider thread: only in a warm workspace, after a
 * pass that pushed or recorded a wait, on the same base branch, release and model.
 */
export function providerSessionDecision(previous: PullRequestWorkspaceRecord | undefined, workspace: string | undefined, current: { base?: string; baseBranch?: string; conflicting?: boolean; release?: string; model?: string }): { resume: boolean; reason: string } {
  if (workspace !== "warm") return { resume: false, reason: `workspace-${workspace ?? "unprepared"}` };
  if (previous?.resumable !== true || !previous.session) return { resume: false, reason: "unfinished-pass" };
  if (current.conflicting) return { resume: false, reason: "conflict" };
  if (previous.baseBranch && previous.baseBranch !== current.baseBranch) return { resume: false, reason: "base-changed" };
  if (!previous.base || !current.base || (previous.base !== current.base && !previous.baseBranch)) return { resume: false, reason: "base-moved" };
  if (previous.release !== current.release) return { resume: false, reason: "new-release" };
  if (previous.model !== current.model) return { resume: false, reason: "model-changed" };
  return { resume: true, reason: "resumed" };
}

function alive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function readRecord(directory: string): Promise<StoredRecord | undefined> {
  const record: unknown = await readFile(join(directory, "state.json"), "utf8").then(JSON.parse, () => undefined);
  return isRuntimeRecord(record) && hasRuntimeType(record.repository, "string") && Number.isSafeInteger(record.number) && hasRuntimeType(record.head, "string")
    // SAFETY: only writeRecord writes state.json, and the fields read above identify its shape.
    ? record as unknown as StoredRecord : undefined;
}

async function writeRecord(directory: string, record: StoredRecord): Promise<void> {
  const path = join(directory, "state.json");
  const temporary = `${path}.${process.pid}.${randomUUID()}`;
  await writeFile(temporary, JSON.stringify(record));
  await rename(temporary, path);
}

async function diskUsage(directory: string): Promise<number> {
  const { stdout } = await exec("du", ["-sk", "--one-file-system", "--", directory], { maxBuffer: 1024 * 1024 });
  return Number(stdout.split(/\s/)[0]) * 1024;
}

function freshBytes(record: StoredRecord): number | undefined {
  return record.bytes !== undefined && Number.isFinite(record.bytes) && (record.bytesAt ?? 0) >= record.at
    ? record.bytes
    : undefined;
}

/**
 * One persistent workspace per open PR under `root`. Each entry holds the trusted host clone
 * (`checkout/`), the provider workspace (`work/`), `state.json` with what the last pass left, and a
 * `lock` file with the owning process ID.
 */
export function createPullRequestWorkspaces(options: {
  root: string;
  now?: () => number;
  /**
   * Deletes the stored provider session of a pass. A pass resumes only the session that a kept entry's resumable
   * record names, so the workspaces delete every other session they see: on each record and on each removal.
   */
  deleteSession?: (repository: string, number: number, session: string) => Promise<void>;
  /** The shared install store (`installGitHubPullRequestWorkspace`'s `store`). Must be on the filesystem of `root`. */
  store?: string;
} & BabysitterWarmWorkspaces): PullRequestWorkspaces {
  const root = resolve(options.root);
  const now = options.now ?? Date.now;
  const budgetBytes = (options.budgetGb ?? 60) * GiB;
  const idleMs = (options.idleDays ?? 7) * DAY;
  const minFreeRatio = (options.minFreePercent ?? (options.minFreeGb === undefined ? 15 : 0)) / 100;
  const minFreeBytes = (options.minFreeGb ?? 0) * GiB;
  const mutexes = new Map<string, Promise<void>>();
  const held = new Set<string>();
  let sweeping: ReturnType<PullRequestWorkspaces["sweep"]> | undefined;
  const storeBoundBytes = budgetBytes / 4;
  let storeSeen: { bytes: number; finished: number; at: number } | undefined;

  /**
   * Keeps the shared install store under a quarter of the workspace budget. The size comes from one
   * `du` walk, repeated only when an install has finished since the last walk and 15 minutes have
   * passed. A store is also dropped without a walk when the disk has less free space than the bound
   * itself, because installs can add more than the bound between two walks. A store to drop is renamed
   * into the trash while no install uses it, then deleted. The check and the rename run without an await
   * between them, so no install starts in between. The next installs fill it again.
   */
  const sweepStore = async (store: string) => {
    const activity = installStoreActivity(store);
    const exists = Boolean(await lstat(store).catch(() => undefined));
    let measured = false;
    const lowDisk = exists && await statfs(store).then(info => info.bavail * info.bsize < storeBoundBytes, () => false);
    if (!exists) storeSeen = { bytes: 0, finished: activity.finished, at: now() };
    else if (lowDisk) storeSeen ??= { bytes: 0, finished: activity.finished, at: now() };
    else if (!storeSeen || (storeSeen.finished !== activity.finished && now() - storeSeen.at >= storeMeasureMs)) {
      const finished = activity.finished;
      storeSeen = { bytes: await diskUsage(store), finished, at: now() };
      measured = true;
    }
    let removed = false;
    if (exists && (lowDisk || storeSeen!.bytes > storeBoundBytes)) {
      await mkdir(root, { recursive: true });
      if (installStoreActivity(store).running === 0) {
        const trash = join(root, `.trash-store-${randomUUID()}`);
        renameSync(store, trash);
        removed = true;
        storeSeen = { bytes: 0, finished: installStoreActivity(store).finished, at: now() };
        await removeTree(trash);
      }
    }
    return { bytes: storeSeen!.bytes, measured, removed };
  };

  const lockMutex = async (name: string) => {
    const previous = mutexes.get(name) ?? Promise.resolve();
    let unlock!: () => void;
    const next = new Promise<void>(resolve => unlock = resolve);
    const chained = previous.then(() => next);
    mutexes.set(name, chained);
    await previous;
    return () => {
      unlock();
      if (mutexes.get(name) === chained) mutexes.delete(name);
    };
  };
  const isLockStale = (name: string, owner: string, info: { mtimeMs: number } | undefined) =>
    owner === "" ? !info || now() - info.mtimeMs > 60_000 : !alive(Number(owner)) || (Number(owner) === process.pid && !held.has(name));
  const hasActiveLock = async (name: string) => {
    if (held.has(name) || mutexes.has(name)) return true;
    const path = join(root, name, "lock");
    const owner = await readFile(path, "utf8").catch(() => undefined);
    if (owner === undefined) return false;
    const info = await lstat(path).catch(() => undefined);
    return !isLockStale(name, owner, info);
  };
  /** Takes the entry's lock file. A lock whose process is gone is stale. */
  const tryLockFile = async (name: string, createDirectory = true) => {
    const path = join(root, name, "lock");
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (createDirectory) await mkdir(join(root, name), { recursive: true });
        const handle = await open(path, "wx");
        try { await handle.writeFile(String(process.pid)); }
        finally { await handle.close(); }
        return true;
      } catch (error) {
        const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
        if (!createDirectory && code === "ENOENT") return false;
        if (code !== "EEXIST") throw error;
      }
      const owner = await readFile(path, "utf8").catch(() => undefined);
      if (owner === undefined) continue;
      const info = await lstat(path).catch(() => undefined);
      if (!isLockStale(name, owner, info)) return false;
      await rm(path, { force: true });
    }
    return false;
  };
  const releaser = (name: string, unlock: () => void) => async (removed = false) => {
    held.delete(name);
    try {
      const path = join(root, name, "lock");
      if (!removed && await readFile(path, "utf8").catch(() => undefined) === String(process.pid)) await rm(path, { force: true });
    } finally {
      unlock();
    }
  };
  const lock = async (name: string, signal?: AbortSignal) => {
    const unlock = await lockMutex(name);
    try {
      while (!await tryLockFile(name)) {
        signal?.throwIfAborted();
        await sleep(500, undefined, { signal });
      }
    } catch (error) {
      unlock();
      throw error;
    }
    held.add(name);
    return releaser(name, unlock);
  };
  /** Takes the entry only when no pass holds it. */
  const tryLock = async (name: string) => {
    if (held.has(name) || mutexes.has(name)) return undefined;
    const unlock = await lockMutex(name);
    if (!await tryLockFile(name, false).catch(() => false)) {
      unlock();
      return undefined;
    }
    held.add(name);
    return releaser(name, unlock);
  };
  /** Moves a locked entry out of the pool in one rename. */
  const trashLocked = async (name: string) => {
    const directory = join(root, name);
    if (!(await lstat(directory).catch(() => undefined))?.isDirectory()) return undefined;
    const trash = join(root, `.trash-${name}-${randomUUID()}`);
    await rename(directory, trash);
    return trash;
  };

  return {
    root,
    resumeThreads: options.resumeThreads === true,
    sweepMs: (options.sweepMinutes ?? 60) * 60_000,
    async acquire(repository, number, signal) {
      const name = entryName(repository, number);
      const directory = join(root, name);
      const release = await lock(name, signal);
      try {
        const checkout = join(directory, "checkout");
        const work = join(directory, "work");
        const existed = Boolean((await lstat(work).catch(() => undefined))?.isDirectory());
        const stored = await readRecord(directory);
        const previous = stored && stored.repository.toLowerCase() === repository.toLowerCase() && stored.number === number ? stored : undefined;
        if (previous) await writeRecord(directory, { ...previous, ok: false, resumable: false });
        await mkdir(checkout, { recursive: true });
        let released = false;
        return {
          checkout,
          work,
          existed,
          previous: previous && { head: previous.head, base: previous.base, baseBranch: previous.baseBranch, snapshot: previous.snapshot, ok: previous.ok, resumable: previous.resumable, release: previous.release, model: previous.model, session: previous.session, outcome: previous.outcome },
          async record(result) {
            await writeRecord(directory, { ...result, version: 1, repository, number, at: now() });
            const kept = result.resumable ? result.session : undefined;
            for (const session of new Set([previous?.session, result.session])) {
              if (session && session !== kept) await options.deleteSession?.(repository, number, session);
            }
          },
          async release() {
            if (released) return;
            released = true;
            await release();
          },
        };
      } catch (error) {
        await release();
        throw error;
      }
    },
    async sweep(status) {
      sweeping ??= (async () => {
        const removed: { name: string; reason: string }[] = [];
        interface SweepCandidate {
          name: string;
          directory: string;
          usedAt: number;
          bytes: number | undefined;
          dropped?: boolean;
          evicted?: boolean;
        }
        const candidates: SweepCandidate[] = [];
        const staleTrash: string[] = [];
        const pendingTrash: string[] = [];
        const deleteSession = async (record: StoredRecord | undefined) => {
          if (record?.session) await options.deleteSession?.(record.repository, record.number, record.session);
        };
        const isLowDisk = async () =>
          (minFreeRatio > 0 || minFreeBytes > 0) && await statfs(root).then(info =>
            info.bavail * info.bsize < minFreeBytes || info.bavail < info.blocks * minFreeRatio, () => false);
        const trashEntry = async ({ name, usedAt }: SweepCandidate) => {
          const release = await tryLock(name);
          if (!release) return { locked: true as const };
          let trash: string | undefined;
          let record: StoredRecord | undefined;
          try {
            record = await readRecord(join(root, name));
            if (record?.at === usedAt) trash = await trashLocked(name);
          } finally {
            await release(trash !== undefined);
          }
          return { locked: false as const, trash, record };
        };
        const evictLowDisk = async (entriesToCheck: readonly SweepCandidate[]) => {
          for (const entry of entriesToCheck) {
            if (entry.dropped || entry.evicted) continue;
            if (!await isLowDisk()) return true;
            const result = await trashEntry(entry);
            if (result.locked) continue;
            if (!result.trash) { entry.dropped = true; continue; }
            entry.evicted = true;
            removed.push({ name: entry.name, reason: "low-disk" });
            await removeTree(result.trash);
            await deleteSession(result.record);
          }
          return false;
        };
        const entries = await readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return [];
          throw error;
        });
        const names: string[] = [];
        for (const entry of entries) {
          if (!entry.isDirectory()) continue;
          if (entry.name.startsWith(".trash-")) staleTrash.push(join(root, entry.name));
          else if (entryPattern.test(entry.name)) names.push(entry.name);
        }
        const classify = async (directory: string, record: StoredRecord | undefined) => {
          const state = record ? await status(record.repository, record.number) : "unknown";
          const usedAt = record?.at ?? (await lstat(directory).catch(() => undefined))?.mtimeMs;
          if (usedAt === undefined) return undefined;
          const reason = state === "terminal" ? "terminal" : state === "unknown" ? "unknown" : now() - usedAt > idleMs ? "idle" : undefined;
          return { usedAt, reason };
        };
        try {
          await mapWithLimit(names, sweepInspectConcurrency, async (name) => {
            if (await hasActiveLock(name)) return;
            const directory = join(root, name);
            const record = await readRecord(directory);
            const classified = await classify(directory, record);
            if (!classified) return;
            if (!classified.reason && record) {
              candidates.push({ name, directory, usedAt: classified.usedAt, bytes: freshBytes(record) });
              return;
            }
            const release = await tryLock(name);
            if (!release) return;
            let trash: string | undefined;
            let current: StoredRecord | undefined;
            let reason = classified.reason;
            try {
              current = await readRecord(directory);
              if (current && (!record || current.at !== record.at)) {
                const refreshed = await classify(directory, current);
                if (!refreshed) return;
                if (!refreshed.reason) {
                  candidates.push({ name, directory, usedAt: refreshed.usedAt, bytes: freshBytes(current) });
                  return;
                }
                reason = refreshed.reason;
              }
              trash = await trashLocked(name);
            } finally {
              await release(trash !== undefined);
            }
            if (trash) {
              removed.push({ name, reason: reason ?? "unknown" });
              pendingTrash.push(trash);
              await deleteSession(current ?? record);
            }
          });
        } finally {
          await mapWithLimit(staleTrash, sweepIoConcurrency, path => removeTree(path).catch(() => undefined));
          await mapWithLimit(pendingTrash, sweepIoConcurrency, removeTree);
        }
        candidates.sort((left, right) => left.usedAt - right.usedAt);
        const checkedNotLowDisk = await evictLowDisk(candidates);
        const surviving = candidates.filter(entry => !entry.evicted && !entry.dropped);
        let confirmedBytes = 0;
        let measuredAny = false;
        const measureBatchSize = budgetBytes === 0 ? 1 : sweepIoConcurrency;
        for (let cursor = surviving.length - 1; cursor >= 0 && confirmedBytes <= budgetBytes;) {
          const batch: SweepCandidate[] = [];
          while (cursor >= 0 && confirmedBytes <= budgetBytes && batch.length < measureBatchSize) {
            const entry = surviving[cursor--]!;
            if (entry.bytes !== undefined) confirmedBytes += entry.bytes;
            else batch.push(entry);
          }
          if (!batch.length) break;
          measuredAny = true;
          await mapWithLimit(batch, sweepIoConcurrency, async (entry) => {
            const release = await tryLock(entry.name);
            if (!release) { entry.dropped = true; return; }
            try {
              const current = await readRecord(entry.directory);
              if (current?.at !== entry.usedAt) { entry.dropped = true; return; }
              const cached = freshBytes(current);
              if (cached !== undefined) { entry.bytes = cached; return; }
              const bytes = await diskUsage(entry.directory);
              await writeRecord(entry.directory, { ...current, bytes, bytesAt: now() });
              entry.bytes = bytes;
            } finally {
              await release(false);
            }
          });
          for (const entry of batch) {
            if (!entry.dropped && entry.bytes !== undefined) confirmedBytes += entry.bytes;
          }
        }
        let total = surviving.reduce((sum, entry) => entry.dropped ? sum : sum + (entry.bytes ?? 0), 0);
        const budgetTrash: string[] = [];
        if (total > budgetBytes) {
          try {
            for (const entry of surviving) {
              if (total <= budgetBytes) break;
              if (entry.dropped || entry.evicted) continue;
              const result = await trashEntry(entry);
              if (result.locked) {
                if (entry.bytes === undefined) entry.dropped = true;
                continue;
              }
              if (!result.trash) { entry.dropped = true; continue; }
              total -= entry.bytes ?? 0;
              entry.evicted = true;
              removed.push({ name: entry.name, reason: "budget" });
              budgetTrash.push(result.trash);
              await deleteSession(result.record);
            }
          } finally {
            await mapWithLimit(budgetTrash, sweepIoConcurrency, removeTree);
          }
        }
        if (!checkedNotLowDisk || measuredAny || budgetTrash.length > 0) await evictLowDisk(surviving);
        let keptBytes = 0;
        let kept = 0;
        for (const entry of surviving) {
          if (entry.dropped || entry.evicted) continue;
          keptBytes += entry.bytes ?? 0;
          kept++;
        }
        return { removed, keptBytes, kept, ...(options.store ? { store: await sweepStore(options.store) } : {}) };
      })().finally(() => { sweeping = undefined; });
      return await sweeping;
    },
  };
}
