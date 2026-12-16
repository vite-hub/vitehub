/**
 * Bounded, account-scoped copies of JSON reads explicitly allowed by the application.
 * Cache eviction never touches drafts or pending writes.
 */
import { localTransaction } from "./client/local.ts"

interface Meta {
  key: string
  size: number
  at: number
}

/** Use one name per projection version. Only pass JSON data safe to keep on this device. */
export function createLocalCache(options: { name: string, account: string, maxBytes: number, maxEntries: number, maxAge: number }) {
  const scope = [options.name, options.account]
  function prune(key?: string, value?: string) {
    return localTransaction<void>(["cache"], (tx, finish) => {
      const cache = tx.objectStore("cache")
      const read = cache.get(scope)
      read.onsuccess = () => {
        const records: Meta[] = read.result ?? []
        const now = Date.now()
        let bytes = 0
        if (key !== undefined && value !== undefined) {
          bytes = new TextEncoder().encode(value).length
          if (bytes > options.maxBytes) return finish()
          cache.put(value, [...scope, key])
        }
        const keep: Meta[] = key !== undefined && value !== undefined ? [{ key, at: now, size: bytes }] : []
        for (const row of records) {
          if (row.key === key && value !== undefined) continue
          if (key === undefined || row.key === key || now - row.at >= options.maxAge || keep.length >= options.maxEntries || bytes + row.size > options.maxBytes) {
            cache.delete([...scope, row.key])
            continue
          }
          bytes += row.size
          keep.push(row)
        }
        if (keep.length) cache.put(keep, scope)
        else cache.delete(scope)
        finish()
      }
    })
  }
  return {
    put: (key: string, value: unknown) => prune(key, JSON.stringify(value)),
    remove: (key: string) => prune(key),
    clear: () => prune(),
    get(key: string) {
      return localTransaction<{ at: number, value: unknown } | undefined>(["cache"], (tx, finish) => {
        const cache = tx.objectStore("cache")
        const read = cache.get(scope)
        read.onsuccess = () => {
          const records: Meta[] = read.result ?? []
          const row = records.find(item => item.key === key)
          if (!row || Date.now() - row.at >= options.maxAge) return finish(undefined)
          const data = cache.get([...scope, key])
          data.onsuccess = () => finish({ at: row.at, value: JSON.parse(data.result) })
        }
      })
    },
  }
}
