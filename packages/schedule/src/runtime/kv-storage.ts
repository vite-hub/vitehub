import type { Duration } from "@vite-hub/runtime"

export interface ScheduleKVSetOptions {
  /** Seconds until the KV store deletes the value. A store that ignores it keeps the value. */
  ttl?: number
}

export interface ScheduleKVStorage {
  delete(key: string): boolean | Promise<boolean> | Promise<void> | void
  get<T = unknown>(key: string): Promise<T | null | undefined> | T | null | undefined
  getMany?(keys: readonly string[]): Promise<readonly unknown[]> | readonly unknown[]
  has(key: string): boolean | Promise<boolean>
  keys(base?: string): Promise<string[]> | string[]
  set<T = unknown>(key: string, value: T, options?: ScheduleKVSetOptions): Promise<void> | void
  /**
   * Writes the value only when the key is missing, in one atomic step, and says whether it wrote. Leave it out when the
   * store cannot do that. Two processes that create the same run then both run it.
   */
  setIfAbsent?<T = unknown>(key: string, value: T, options?: ScheduleKVSetOptions): Promise<boolean> | boolean
}

interface ViteHubKVStorage {
  capabilities?: { setIfAbsent?: boolean }
  delete(key: string): Promise<readonly [unknown, unknown]>
  get<T = unknown>(key: string): Promise<readonly [unknown, T | null | undefined]>
  getMany?(keys: readonly string[]): Promise<readonly [unknown, readonly unknown[] | undefined]>
  has(key: string): Promise<readonly [unknown, boolean | undefined]>
  list(options: { prefix?: string }): Promise<readonly [unknown, { items: Array<{ key: string }> } | undefined]>
  set<T = unknown>(key: string, value: T, options?: { ttl?: Duration }): Promise<readonly [unknown, unknown]>
  setIfAbsent?<T = unknown>(key: string, value: T, options?: { ttl?: Duration }): Promise<readonly [unknown, boolean | undefined]>
}

export function createScheduleKVStorage(kvStore: ViteHubKVStorage): ScheduleKVStorage {
  return {
    async delete(key) {
      const [error] = await kvStore.delete(key)
      if (error) throw error
    },
    async get<T = unknown>(key: string) {
      const [error, value] = await kvStore.get<T>(key)
      if (error) throw error
      return value
    },
    ...(kvStore.getMany && { async getMany(keys: readonly string[]) {
      const [error, values] = await kvStore.getMany!(keys)
      if (error) throw error
      return values ?? []
    } }),
    async has(key) {
      const [error, value] = await kvStore.has(key)
      if (error) throw error
      return value ?? false
    },
    async keys(base) {
      const [error, value] = await kvStore.list({ prefix: base && !/[:/\\]$/.test(base) ? `${base}:` : base })
      if (error) throw error
      return value?.items.map(item => item.key) ?? []
    },
    async set(key, value, options) {
      const [error] = await kvStore.set(key, value, options?.ttl === undefined ? undefined : { ttl: `${options.ttl}s` })
      if (error) throw error
    },
    ...(kvStore.capabilities?.setIfAbsent && kvStore.setIfAbsent && { async setIfAbsent(key, value, options) {
      const [error, written] = await kvStore.setIfAbsent!(key, value, options?.ttl === undefined ? undefined : { ttl: `${options.ttl}s` })
      if (error) throw error
      return written ?? false
    } }),
  }
}
