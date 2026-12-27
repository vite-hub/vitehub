/*
 * Owns the removal of large directory trees, such as a PR workspace with its `node_modules`.
 *
 * `removeTree` resolves when the tree is gone and rejects when it could not be removed. A missing
 * path is not an error, and symbolic links are removed, not followed.
 *
 * The removal runs in an `rm` child process. A recursive `rm()` in this process puts one request per
 * file on the libuv thread pool, which DNS lookups and all other file reads share, and allocates on
 * the main thread for each entry. When the child cannot start or fails, `rm()` in this process
 * removes what is left and reports the error, so a host without an `rm` program keeps working.
 */
import { execFile } from "node:child_process";
import { rm } from "node:fs/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);

/** Removes `path` and everything below it. */
export async function removeTree(path: string): Promise<void> {
  await removeTrees([path]);
}

/** Removes independent trees in sequential batches, keeping child count and argument lists bounded. */
export async function removeTrees(paths: string[]): Promise<void> {
  const batchSize = 256;
  for (let offset = 0; offset < paths.length; offset += batchSize) {
    const batch = paths.slice(offset, offset + batchSize);
    try {
      await exec("rm", ["-rf", "--", ...batch]);
    } catch {
      await Promise.all(batch.map(path => rm(path, { recursive: true, force: true, maxRetries: 3 })));
    }
  }
}
