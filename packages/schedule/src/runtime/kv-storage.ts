import type { Duration } from "@vite-hub/runtime"

export interface ScheduleKVSetOptions {
  /** Seconds until the KV store deletes the value. A store that ignores it keeps the value. */
  ttl?: number
}

export interface ScheduleKVStorage {
  delete(key: string): boolean | Promise<boolean> | Promise<void> | void
  get<T = unknown>(key: string): Promise<T | null | undefined> | T | null | undefined
  has(key: string): boolean | Promise<boolean>
  keys(base?: string): Promise<string[]> | string[]
  set<T = unknown>(key: string, value: T, options?: ScheduleKVSetOptions): Promise<void> | void
}

interface ViteHubKVStorage {
  delete(key: string): Promise<readonly [unknown, unknown]>
  get<T = unknown>(key: string): Promise<readonly [unknown, T | null | undefined]>
  has(key: string): Promise<readonly [unknown, boolean | undefined]>
  list(options: { prefix?: string }): Promise<readonly [unknown, { items: Array<{ key: string }> } | undefined]>
  set<T = unknown>(key: string, value: T, options?: { ttl?: Duration }): Promise<readonly [unknown, unknown]>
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
  }
}
