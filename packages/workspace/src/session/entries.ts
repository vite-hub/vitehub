/*
 * Resolves the sorted Workspace entries materialized into a Session host.
 * Walks requested paths and directory levels with bounded concurrency while
 * keeping periodic progress reporting and abort cancellation intact.
 * Does not read file contents or mutate the host filesystem.
 */
import { mapWithLimit } from "@vite-hub/internal/concurrency"

import { createPeriodicWorkspaceProgress, type WorkspaceProgressReporter } from "./progress.ts"
import { isMissingWorkspacePathError } from "./scope.ts"

import type { Workspace, WorkspaceEntry } from "../core/types.ts"

const sessionEntriesProgressIntervalMs = 5_000
const sessionEntriesConcurrency = 16

export async function listSessionEntries(
  workspace: Pick<Workspace, "list" | "stat">,
  options: {
    isExcluded: (path: string) => boolean
    paths?: string[]
    progress?: WorkspaceProgressReporter
    signal?: AbortSignal
  },
): Promise<WorkspaceEntry[]> {
  const { isExcluded, paths, progress, signal: abortSignal } = options
  abortSignal?.throwIfAborted()
  const entries = new Map<string, WorkspaceEntry>()
  const directories = paths ? [] : [""]
  let completedDirectories = 0
  let completedListingMs = 0
  let activeListings = 0
  let activeListingStartedAt: number | undefined

  const snapshot = () => ({
    directories: completedDirectories,
    entries: entries.size,
    listingMs: completedListingMs + (activeListingStartedAt === undefined ? 0 : Math.max(0, Date.now() - activeListingStartedAt)),
  })
  const tracker = progress ? createPeriodicWorkspaceProgress(progress, sessionEntriesProgressIntervalMs, snapshot) : undefined

  let failed = false
  tracker?.start()
  try {
    if (paths) {
      const statPaths = paths.filter(path => !isExcluded(path) || path === ".vitehub")
      const stats = await mapWithLimit(statPaths, sessionEntriesConcurrency, async (path) => {
        abortSignal?.throwIfAborted()
        return await workspace.stat(path).catch((error) => {
          if (isMissingWorkspacePathError(error)) return undefined
          throw error
        })
      })
      for (const stat of stats) {
        if (!stat) continue
        if (!isExcluded(stat.path)) entries.set(stat.path, stat)
        if (stat.type === "directory") directories.push(stat.path)
      }
      if (directories.length > 0) await tracker?.maybeUpdate()
    }

    const visited = new Set<string>()
    let frontier = directories
    while (frontier.length > 0) {
      abortSignal?.throwIfAborted()
      const batch: string[] = []
      for (const directory of frontier) {
        if (visited.has(directory)) continue
        visited.add(directory)
        batch.push(directory)
      }
      if (!batch.length) break
      const nextFrontier: string[] = []
      let remainingInBatch = batch.length
      await mapWithLimit(batch, sessionEntriesConcurrency, async (directory) => {
        abortSignal?.throwIfAborted()
        if (activeListings === 0) activeListingStartedAt = Date.now()
        activeListings++
        let listed: WorkspaceEntry[]
        try {
          listed = await workspace.list(directory)
        }
        finally {
          activeListings--
          if (activeListings === 0 && activeListingStartedAt !== undefined) {
            completedListingMs += Math.max(0, Date.now() - activeListingStartedAt)
            activeListingStartedAt = undefined
          }
        }
        completedDirectories++
        remainingInBatch--
        for (const entry of listed) {
          const excluded = isExcluded(entry.path)
          if (!excluded) entries.set(entry.path, entry)
          if (entry.type === "directory" && (!excluded || entry.path === ".vitehub")) {
            nextFrontier.push(entry.path)
          }
        }
        if (remainingInBatch > 0 || nextFrontier.length > 0) await tracker?.maybeUpdate()
      })
      frontier = nextFrontier
    }
  }
  catch (error) {
    failed = true
    throw error
  }
  finally {
    await tracker?.stop()
  }
  if (!failed) tracker?.throwIfFailed()
  return [...entries.values()].sort((left, right) => left.path.localeCompare(right.path))
}
