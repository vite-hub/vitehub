import { useStorage } from "nitro/storage"

import { deleteCacheEntries, getCacheEntry, listCacheEntries } from "./entries.ts"

import type { CacheDeleteResult, CacheGetResult, CacheListResult, CacheStorage } from "./entries.ts"

function storage(): CacheStorage {
  const cache = useStorage("cache")
  const mounts = cache.getMounts?.("cache").filter(mount => mount.base.startsWith("cache:"))
  const mount = mounts?.length === 1 ? mounts[0] : undefined
  if (mount?.base === "cache:" && mount.driver.name === "vitehub-kv") {
    // SAFETY: The vitehub-kv driver accepts relative keys in removeItems, which Unstorage omits from its Driver type.
    const driver = mount.driver as typeof mount.driver & Pick<CacheStorage, "removeItems">
    if (driver.removeItems) return { ...cache, removeItems: driver.removeItems.bind(driver) }
  }
  return cache
}

export const listCache = (input: { cursor?: string, limit?: number, prefix?: string }): Promise<CacheListResult> => listCacheEntries(storage(), input)
export const getCache = (input: { key: string }): Promise<CacheGetResult> => getCacheEntry(storage(), input)
export const deleteCache = (input: { key?: string, prefix?: string }): Promise<CacheDeleteResult> => deleteCacheEntries(storage(), input)
