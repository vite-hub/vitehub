import { mkdir, mkdtemp, readdir, rename, rm, rmdir, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
    expect(await readdir(root)).toEqual([]);
  });

  it("takes the lock again when a late waiter removes it before the owner is written", async () => {
    const root = await mkdtemp(join(tmpdir(), "file-lock-"));
    roots.push(root);
    const path = join(root, "lock");
    let removed = false;
    const release = await acquireFileLock(path, undefined, {
      writeFile: async (...args) => {
        if (!removed) {
          removed = true;
          await rmdir(path);
        }
        return writeFile(...args);
      },
    });

    expect(await readdir(path)).toEqual(["owner.json"]);
    await release();
    expect(await readdir(root)).toEqual([]);
  });

  it("waits when another waiter writes the owner first", async () => {
    const root = await mkdtemp(join(tmpdir(), "file-lock-"));
    roots.push(root);
    const path = join(root, "lock");
    const events: string[] = [];
    const release = await acquireFileLock(path, undefined, {
      writeFile: async (...args) => {
        if (!events.length) {
          events.push("removed");
          await rmdir(path);
          const other = await acquireFileLock(path);
          setTimeout(() => {
            events.push("other released");
            void other();
          }, 100);
        }
        return writeFile(...args);
      },
    });

    events.push("acquired");
    expect(events).toEqual(["removed", "other released", "acquired"]);
    await release();
  });
});
