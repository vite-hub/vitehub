/*
 * Searches materialized Workspace Store files in bounded read batches while preserving entry
 * order, match limits, and caller-driven refresh aborts. Does not materialize or mutate files.
 */
import { isWorkspaceBytes, normalizeWorkspacePath } from "../core/path.ts"
import { createSearchRegExp, searchText } from "../core/search.ts"

import type { WorkspaceFile, WorkspaceSearchHit, WorkspaceSearchQuery, WorkspaceStore } from "../core/types.ts"

const searchReadConcurrency = 16
const searchUtf8Decoder = new TextDecoder()

export async function searchMaterializedStore(
  store: WorkspaceStore,
  query: WorkspaceSearchQuery,
  seenHits: Set<string>,
  refreshMatchingFile?: (file: WorkspaceFile) => Promise<boolean>,
): Promise<WorkspaceSearchHit[] | undefined> {
  const limit = query.limit ?? 100
  if (limit <= 0) return []
  const result: WorkspaceSearchHit[] = []
  const normalizedPaths = query.paths?.map(path => normalizeWorkspacePath(path))
  const entries = normalizedPaths?.length && !normalizedPaths.includes("")
    ? (await Promise.all([...new Set(normalizedPaths)].map(async (path) => {
        const stat = await store.stat(path)
        if (stat?.type === "file") return [stat]
        return await store.list(path, { recursive: true })
      }))).flat()
    : await store.glob("**/*")

  const seen = new Set<string>()
  const uniquePaths: string[] = []
  for (const entry of entries) {
    if (entry.type !== "file" || seen.has(entry.path)) continue
    seen.add(entry.path)
    uniquePaths.push(entry.path)
  }

  const expression = createSearchRegExp(query)
  for (let offset = 0; offset < uniquePaths.length && result.length < limit; offset += searchReadConcurrency) {
    const batch = uniquePaths.slice(offset, offset + searchReadConcurrency)
    const files = await Promise.all(batch.map(async path => await store.readFile(path)))
    for (let index = 0; index < batch.length; index++) {
      const file = files[index]
      if (!file) continue
      const text = isWorkspaceBytes(file.content) ? searchUtf8Decoder.decode(file.content) : file.content
      const hits = searchText(batch[index]!, text, { ...query, limit: limit - result.length }, seenHits, expression)
      if (hits.length && refreshMatchingFile && await refreshMatchingFile(file)) return
      result.push(...hits)
      if (result.length >= limit) break
    }
  }

  return result.slice(0, limit)
}
