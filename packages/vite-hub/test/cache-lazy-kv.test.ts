import { describe, expect, it, vi } from "vitest"

const kv = vi.hoisted(() => ({ loads: 0, uses: [] as string[] }))

vi.mock("nitro/kv", async () => {
  const { createStorage } = await import("unstorage")
  kv.loads++
  const storage = createStorage()
  return { useKV: (base = "") => (kv.uses.push(base), storage) }
})

vi.mock("nitro/cache", () => ({
  defineCachedFunction: <T>(fn: T) => fn,
  defineCachedHandler: <T>(handler: T) => handler,
}))

describe("vite-hub/cache without a KV store", () => {
  it("loads nitro/kv on the first tag call, not on import", async () => {
    const { invalidateTag } = await import("../src/cache.ts")
    expect(kv.loads).toBe(0)

    await invalidateTag("post")
    await invalidateTag(["post", "user"])

    expect(kv.loads).toBe(1)
    expect(kv.uses.every(base => base === "cache")).toBe(true)
    expect(kv.uses).toHaveLength(2)
  })
})
