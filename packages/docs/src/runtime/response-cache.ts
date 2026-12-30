export interface BoundedAsyncCache<T> {
  get(key: string, load: () => Promise<T>): Promise<T>
}

/**
 * Bounded LRU cache with in-flight promise deduplication for static production responses.
 * Rejections are evicted immediately so subsequent requests retry cleanly.
 */
export function createBoundedAsyncCache<T>(maxEntries = 8, shouldCache?: (value: T) => boolean): BoundedAsyncCache<T> {
  const values = new Map<string, T>()
  const inflight = new Map<string, Promise<T>>()
  return {
    async get(key, load) {
      if (values.has(key)) {
        const hit = values.get(key)!
        values.delete(key)
        values.set(key, hit)
        return hit
      }
      let pending = inflight.get(key)
      if (!pending) {
        pending = load().then((value) => {
          if (!shouldCache || shouldCache(value)) {
            values.delete(key)
            values.set(key, value)
            while (values.size > maxEntries) {
              const oldest = values.keys().next().value
              if (oldest !== undefined) values.delete(oldest)
            }
          }
          return value
        }).finally(() => {
          inflight.delete(key)
        })
        inflight.set(key, pending)
      }
      return await pending
    },
  }
}
