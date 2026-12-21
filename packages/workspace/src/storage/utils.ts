import { sha256 } from "../core/path.ts"

import type { WorkspaceDiff, WorkspaceEntry, WorkspaceSnapshot, WorkspaceStore } from "../core/types.ts"

const snapshotStatConcurrency = 16

async function mapWithConcurrency<T, U>(values: readonly T[], concurrency: number, visit: (value: T) => Promise<U>) {
  const results: U[] = []
  let next = 0
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (next < values.length) {
      const index = next++
      results[index] = await visit(values[index]!)
    }
  }))
  return results
}

export async function createCurrentSnapshotFromStore(store: WorkspaceStore, name?: string): Promise<WorkspaceSnapshot> {
  const entries = await store.list("", { recursive: true })
  const completeEntries = await mapWithConcurrency(entries, snapshotStatConcurrency, async (entry) => {
    if (entry.type !== "file" || entry.digest) return entry
    return await store.stat(entry.path) || entry
  })
  return await createSnapshotFromEntries(completeEntries, name)
}

export async function createSnapshotFromEntries(entries: WorkspaceEntry[], name?: string): Promise<WorkspaceSnapshot> {
  const snapshotEntries: WorkspaceSnapshot["entries"] = Object.create(null)
  for (const entry of entries) {
    snapshotEntries[entry.path] = {
      digest: entry.digest,
      metadata: entry.metadata,
      size: entry.size,
      type: entry.type,
    }
  }

  return {
    createdAt: new Date(),
    entries: snapshotEntries,
    id: await sha256({ entries: snapshotEntries, name, createdAt: Date.now() }),
    name,
  }
}

export function diffSnapshots(
  from: WorkspaceSnapshot | undefined,
  to: WorkspaceSnapshot,
  options: { compareMissingDigests?: boolean } = {},
): WorkspaceDiff {
  const entries: WorkspaceDiff["entries"] = []
  const keys = new Set([...Object.keys(from?.entries || {}), ...Object.keys(to.entries)])
  for (const path of [...keys].sort()) {
    const before = from && Object.hasOwn(from.entries, path) ? from.entries[path] : undefined
    const after = Object.hasOwn(to.entries, path) ? to.entries[path] : undefined
    if (!before && after) entries.push({ path, type: "added", after })
    else if (before && !after) entries.push({ path, type: "removed", before })
    else if (before && after) {
      const compareDigest = options.compareMissingDigests || (before.digest !== undefined && after.digest !== undefined)
      if (
        (compareDigest && before.digest !== after.digest)
        || before.type !== after.type
        || before.size !== after.size
        || JSON.stringify(before.metadata) !== JSON.stringify(after.metadata)
      ) {
        entries.push({ path, type: "modified", before, after })
      }
    }
  }
  return { from: from?.id, to: to.id, entries }
}
