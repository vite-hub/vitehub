import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rmdir, rm, stat, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";

import { abortable } from "./abortable.ts";
import { runtimeRecord } from "./runtime-type.ts";

/**
 * Acquire a cross-process lock directory. A lock whose owner process is gone
 * on this host, or whose owner record stays unreadable, is treated as stale.
 */
export async function acquireFileLock(
  path: string,
  abortSignal?: AbortSignal,
  options: { rename?: typeof rename; rmdir?: typeof rmdir; writeFile?: typeof writeFile } = {},
): Promise<() => Promise<void>> {
  const moveLock = options.rename ?? rename;
  const removeLock = options.rmdir ?? rmdir;
  const writeOwner = options.writeFile ?? writeFile;
  const token = randomUUID();
  while (true) {
    abortSignal?.throwIfAborted();
    const acquired = await mkdir(path, { mode: 0o700 }).then(
      () => true,
      async (error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
        const staleToken = await staleLock(path);
        if (staleToken) {
          const stillStale = async () => (await staleLock(path)) === staleToken;
          if (await stillStale())
            await removeLock(path).catch(async () => {
              if (await stillStale()) await moveLock(path, `${path}.stale-${staleToken}`);
            }).catch(() => undefined);
          return false;
        }
        return false;
      },
    );
    if (acquired) {
      try {
        await writeOwner(
          join(path, "owner.json"),
          JSON.stringify({ host: hostname(), pid: process.pid, token }),
          { flag: "wx", mode: 0o600 },
        );
      } catch (error) {
        const lostToAnotherWaiter = error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "EEXIST");
        if (lostToAnotherWaiter) continue;
        await rm(path, { force: true, recursive: true }).catch(() => undefined);
        throw error;
      }
      let released = false;
      return async () => {
        if (released) return;
        await rm(path, { force: true, recursive: true });
        released = true;
      };
    }
    await abortable(new Promise((resolvePromise) => setTimeout(resolvePromise, 25)), abortSignal);
  }
}

async function staleLock(path: string) {
  const owner = await readFile(join(path, "owner.json"), "utf8").then(
    (value) => {
      try {
        return runtimeRecord(JSON.parse(value));
      } catch {
        return undefined;
      }
    },
    () => undefined,
  );
  if (!owner) {
    const item = await stat(path).catch(() => undefined);
    return item && Date.now() - item.mtimeMs > 5_000
      ? `invalid-${item.dev}-${item.ino}-${Math.floor(item.mtimeMs)}`
      : undefined;
  }
  const { host, pid, token } = owner;
  if (host !== hostname() || typeof pid !== "number" || typeof token !== "string") return undefined;
  try {
    process.kill(pid, 0);
    return undefined;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ESRCH" ? token : undefined;
  }
}
