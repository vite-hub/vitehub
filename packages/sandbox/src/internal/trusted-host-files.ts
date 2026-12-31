import { lstat, readdir } from "node:fs/promises";
import { join, posix } from "node:path";
import { mapWithLimit } from "@vite-hub/internal/concurrency";

import type { SandboxFileEntry } from "../index.ts";
import { isExcludedSandboxPath, normalizeExcludedSandboxPaths } from "./file-listing.ts";

const listConcurrency = 32;

export async function listTrustedHostFiles(options: {
  abortSignal?: AbortSignal;
  exclude?: readonly string[];
  path: string;
  recursive?: boolean;
  root: string;
}): Promise<SandboxFileEntry[]> {
  options.abortSignal?.throwIfAborted();
  const excluded = normalizeExcludedSandboxPaths(options.exclude);
  if (isExcludedSandboxPath(options.path, excluded)) return [];
  const entries: SandboxFileEntry[] = [];
  let frontier: Array<{ directory: string; logicalDirectory: string }> = [
    { directory: options.root, logicalDirectory: options.path },
  ];
  while (frontier.length > 0) {
    options.abortSignal?.throwIfAborted();
    const dirResults = await mapWithLimit(frontier, listConcurrency, async ({ directory, logicalDirectory }) => {
      options.abortSignal?.throwIfAborted();
      const dirents = await readdir(directory, { withFileTypes: true });
      const nextDirs: Array<{ directory: string; logicalDirectory: string }> = [];
      const needStat: Array<{ isFile: boolean; logicalPath: string; physicalPath: string }> = [];
      const directEntries: SandboxFileEntry[] = [];
      for (const entry of dirents) {
        const logicalPath = posix.join(logicalDirectory, entry.name);
        if (isExcludedSandboxPath(logicalPath, excluded)) continue;
        const physicalPath = join(directory, entry.name);
        if (entry.isDirectory()) {
          directEntries.push({ path: logicalPath, size: undefined, type: "directory" });
          if (options.recursive) nextDirs.push({ directory: physicalPath, logicalDirectory: logicalPath });
        } else if (entry.isSymbolicLink()) {
          directEntries.push({ path: logicalPath, size: undefined, type: "symlink" });
        } else {
          needStat.push({ isFile: entry.isFile(), logicalPath, physicalPath });
        }
      }
      return { directEntries, needStat, nextDirs };
    });

    const pendingStats: Array<{ isFile: boolean; logicalPath: string; physicalPath: string }> = [];
    const nextFrontier: Array<{ directory: string; logicalDirectory: string }> = [];
    for (const result of dirResults) {
      for (const entry of result.directEntries) entries.push(entry);
      for (const item of result.needStat) pendingStats.push(item);
      for (const nextDir of result.nextDirs) nextFrontier.push(nextDir);
    }

    if (pendingStats.length > 0) {
      const statResults = await mapWithLimit(pendingStats, listConcurrency, async (pending) => {
        options.abortSignal?.throwIfAborted();
        const item = await lstat(pending.physicalPath);
        if (pending.isFile) {
          return { entry: { path: pending.logicalPath, size: item.size, type: "file" as const } };
        }
        const type: SandboxFileEntry["type"] = item.isDirectory()
          ? "directory"
          : item.isSymbolicLink()
            ? "symlink"
            : "file";
        return {
          entry: { path: pending.logicalPath, size: item.isFile() ? item.size : undefined, type },
          nextDir: options.recursive && type === "directory"
            ? { directory: pending.physicalPath, logicalDirectory: pending.logicalPath }
            : undefined,
        };
      });
      for (const { entry, nextDir } of statResults) {
        entries.push(entry);
        if (nextDir) nextFrontier.push(nextDir);
      }
    }

    frontier = nextFrontier;
  }
  return entries.sort((left, right) => left.path.localeCompare(right.path));
}

export async function statTrustedHostFile(options: {
  abortSignal?: AbortSignal;
  path: string;
  target: string;
}): Promise<SandboxFileEntry | null> {
  options.abortSignal?.throwIfAborted();
  const item = await lstat(options.target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  });
  if (!item) return null;
  return {
    path: options.path,
    size: item.isFile() ? item.size : undefined,
    type: item.isDirectory() ? "directory" : item.isSymbolicLink() ? "symlink" : "file",
  };
}
