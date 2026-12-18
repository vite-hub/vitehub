import { mkdir, mkdtemp, readdir, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

let slowFirstRemoval = true;
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const slow = <Args extends unknown[], Result>(fn: (...args: Args) => Promise<Result>) =>
    async (...args: Args) => {
      if (slowFirstRemoval) {
        slowFirstRemoval = false;
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      return fn(...args);
    };
  return { ...actual, rename: slow(actual.rename), rmdir: slow(actual.rmdir) };
});

const { acquireFileLock } = await import("../src/internal/file-lock.ts");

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
      const release = await acquireFileLock(path);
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
});
