import { mkdir, mkdtemp, open, readdir, rename, rm, rmdir, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { acquireFileLock } from "../src/internal/file-lock.ts";

let slowFirstRemoval = true;
const slow = <Args extends unknown[], Result>(fn: (...args: Args) => Promise<Result>) =>
  async (...args: Args) => {
    if (slowFirstRemoval) {
      slowFirstRemoval = false;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return fn(...args);
  };
const slowRemoval = { rename: slow(rename), rmdir: slow(rmdir) };

const roots: string[] = [];
afterEach(async () => {
  slowFirstRemoval = true;
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

describe("acquireFileLock", () => {
  it("keeps a lock taken by one waiter when another waiter still holds a stale view", async () => {
    const root = await mkdtemp(join(tmpdir(), "file-lock-"));
    roots.push(root);
    const path = join(root, "lock");
    await mkdir(path);
    await writeFile(join(path, "owner.json"), "");
    const old = new Date(Date.now() - 60_000);
    await utimes(path, old, old);

    const exists = (target: string) => stat(target).then(() => true, () => false);
    let holders = 0;
    let maxHolders = 0;
    let ownerLostWhileHeld = false;
    const worker = async () => {
      const release = await acquireFileLock(path, undefined, slowRemoval);
      holders += 1;
      maxHolders = Math.max(maxHolders, holders);
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (!(await exists(join(path, "owner.json")))) ownerLostWhileHeld = true;
      holders -= 1;
      await release();
    };
    await Promise.all([worker(), worker()]);

    expect(maxHolders).toBe(1);
    expect(ownerLostWhileHeld).toBe(false);
    expect(await readdir(root)).toEqual([expect.stringMatching(/^lock\.stale-/)]);
  });

  it("replaces an empty stale directory with a complete lock", async () => {
    const root = await mkdtemp(join(tmpdir(), "file-lock-"));
    roots.push(root);
    const path = join(root, "lock");
    await mkdir(path);
    await utimes(path, 1, 1);
    const release = await acquireFileLock(path);
    expect(await readdir(path)).toEqual(["owner.json"]);
    await release();
    expect(await readdir(root)).toEqual([]);
  });

  it("waits if another holder acquires while the owner file is open", async () => {
    const root = await mkdtemp(join(tmpdir(), "file-lock-"));
    roots.push(root);
    const path = join(root, "lock");
    const events: string[] = [];
    const release = await acquireFileLock(path, undefined, {
      writeFile: async (file, data) => {
        if (typeof file !== "string" || typeof data !== "string") throw new Error("Expected text");
        const handle = await open(file, "wx");
        try {
          await utimes(dirname(file), 1, 1);
          const other = await acquireFileLock(path);
          await handle.writeFile(data);
          setTimeout(() => {
            events.push("other released");
            void other();
          }, 100);
        } finally {
          await handle.close();
        }
      },
    });

    events.push("acquired");
    expect(events).toEqual(["other released", "acquired"]);
    await release();
    expect(await readdir(root)).toEqual([]);
  });

  it("keeps the next holder safe during cleanup and retry", async () => {
    const root = await mkdtemp(join(tmpdir(), "file-lock-"));
    roots.push(root);
    const path = join(root, "lock");
    let next: (() => Promise<void>) | undefined;
    const release = await acquireFileLock(path, undefined, {
      rm: async (target, options) => {
        if (!next) {
          next = await acquireFileLock(path, AbortSignal.timeout(1000));
          throw new Error("cleanup failed");
        }
        await rm(target, options);
      },
    });

    await expect(release()).rejects.toThrow("cleanup failed");
    await release();
    expect(await readdir(path)).toEqual(["owner.json"]);
    await next?.();
    expect(await readdir(root)).toEqual([]);
  });

  it("leaves a fresh empty directory for an older writer", async () => {
    const root = await mkdtemp(join(tmpdir(), "file-lock-"));
    roots.push(root);
    const path = join(root, "lock");
    await mkdir(path);
    await expect(acquireFileLock(path, AbortSignal.timeout(100))).rejects.toMatchObject({
      name: "TimeoutError",
    });
    expect(await readdir(path)).toEqual([]);
  });

  it("does not reclaim an old directory on an owner read error", async () => {
    const root = await mkdtemp(join(tmpdir(), "file-lock-"));
    roots.push(root);
    const path = join(root, "lock");
    await mkdir(join(path, "owner.json"), { recursive: true });
    await utimes(path, 1, 1);
    await expect(acquireFileLock(path, AbortSignal.timeout(100))).rejects.toMatchObject({
      name: "TimeoutError",
    });
    expect(await readdir(root)).toEqual(["lock"]);
  });
});
