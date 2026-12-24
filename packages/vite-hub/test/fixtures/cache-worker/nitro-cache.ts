import { defineCachedFunction as defineOcacheFunction, type CacheOptions, type StorageInterface } from "ocache"

const entries = new Map<string, unknown>()

export const storedKeys = () => [...entries.keys()]

const storage = (): StorageInterface => ({
  get: async <T>(key: string) => (entries.get(key) ?? null) as T | null,
  set: async (key, value) => {
    await new Promise(done => setTimeout(done, 200))
    entries.set(key, structuredClone(value))
  },
})

export function defineCachedFunction<T, ArgsT extends unknown[]>(fn: (...args: ArgsT) => T | Promise<T>, opts: CacheOptions<T, ArgsT> = {}) {
  return defineOcacheFunction(fn, { group: "nitro/functions", storage, ...opts })
}

export function defineCachedHandler(): never {
  throw new TypeError("The Worker of this test has no cached handler.")
}
