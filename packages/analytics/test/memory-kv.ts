import type { KVStorage } from "@vite-hub/kv"

type AnalyticsKV = Pick<KVStorage, "capabilities" | "delete" | "get" | "list" | "set" | "setIfAbsent">

export function memoryKV(): AnalyticsKV & { values: Map<string, unknown> } {
  const values = new Map<string, unknown>()
  const kv = {
    values,
    capabilities: { setIfAbsent: true },
    get: async (key: string) => [undefined, values.get(key) ?? null],
    set: async (key: string, value: unknown) => {
      values.set(key, structuredClone(value))
      return [undefined, undefined]
    },
    setIfAbsent: async (key: string, value: unknown) => {
      if (values.has(key)) return [undefined, false]
      values.set(key, value)
      return [undefined, true]
    },
    delete: async (key: string) => {
      values.delete(key)
      return [undefined, undefined]
    },
    list: async ({ cursor, prefix = "" }: { cursor?: string, prefix?: string }) => {
      const keys = [...values.keys()].filter(key => key.startsWith(prefix)).sort()
      const start = Number(cursor ?? 0)
      const page = keys.slice(start, start + 100)
      return [undefined, { items: page.map(key => ({ key, value: values.get(key) })), cursor: start + 100 < keys.length ? String(start + 100) : null }]
    },
  }
  return kv as unknown as AnalyticsKV & { values: Map<string, unknown> }
}
