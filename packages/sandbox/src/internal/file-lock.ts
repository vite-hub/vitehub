import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";

import { abortable } from "./abortable.ts";
import { runtimeRecord } from "./runtime-type.ts";

/**
 * Acquire a cross-process lock directory. A lock whose owner process is gone
 * on this host, or whose owner record stays missing or malformed, is treated as stale.
 */
export async function acquireFileLock(
  path: string,
  abortSignal?: AbortSignal,
  options: { rename?: typeof rename; rm?: typeof rm; rmdir?: typeof rmdir; writeFile?: typeof writeFile } = {},
): Promise<() => Promise<void>> {
  const moveLock = options.rename ?? rename;
  const removeLock = options.rmdir ?? rmdir;
  const writeOwner = options.writeFile ?? writeFile;
  const token = randomUUID();
  const pending = `${path}.pending-${token}`;
  abortSignal?.throwIfAborted();
  const record = join(pending, "owner.json");
  await mkdir(pending, { mode: 0o700 });
  try {
    await writeOwner(
      record,
      JSON.stringify({ host: hostname(), pid: process.pid, token }),
      { flag: "wx", mode: 0o600 },
    );
    while (true) {
      abortSignal?.throwIfAborted();
      let created = false;
      try {
        await mkdir(path, { mode: 0o700 });
        created = true;
        await link(record, join(path, "owner.json"));
        break;
      } catch (error) {
        if (!(error instanceof Error && "code" in error)) throw error;
        if (created && error.code === "ENOENT") continue;
        if (error.code !== "EEXIST") throw error;
      }
      const staleToken = await staleLock(path);
      if (staleToken && (await staleLock(path)) === staleToken) {
        await removeLock(path).catch(async () => {
          if ((await staleLock(path)) === staleToken)
            await moveLock(path, `${path}.stale-${staleToken}`);
        }).catch(() => undefined);
      }
      await abortable(new Promise((resolvePromise) => setTimeout(resolvePromise, 25)), abortSignal);
    }
  } catch (error) {
    await rm(pending, { force: true, recursive: true }).catch(() => undefined);
    throw error;
  }
  let detached = false;
  let released = false;
  return async () => {
    if (released) return;
    if (!detached) {
      await rename(path, join(pending, "released"));
      detached = true;
    }
    await (options.rm ?? rm)(pending, { force: true, recursive: true });
    released = true;
  };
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
    (error: NodeJS.ErrnoException) => error.code === "ENOENT" ? undefined : null,
  );
  if (owner === null) return undefined;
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
