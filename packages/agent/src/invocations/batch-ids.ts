const defaultIdChunkSize = 500

export async function fetchByIds<T extends { id: string }>(
  ids: readonly string[],
  fetchChunk: (uniqueIds: readonly string[]) => Promise<readonly T[]>,
  options?: { chunkSize?: number, clone?: (item: T) => T },
): Promise<T[]> {
  if (ids.length === 0) return []
  const unique = [...new Set(ids)]
  const chunkSize = options?.chunkSize ?? defaultIdChunkSize
  const byId = new Map<string, T>()
  for (let start = 0; start < unique.length; start += chunkSize) {
    const rows = await fetchChunk(unique.slice(start, start + chunkSize))
    for (const row of rows) byId.set(row.id, row)
  }
  const clone = options?.clone
  const ordered: T[] = []
  for (const id of ids) {
    const found = byId.get(id)
    if (found) ordered.push(clone ? clone(found) : found)
  }
  return ordered
}
