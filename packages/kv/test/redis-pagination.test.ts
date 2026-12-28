import { expect, it, vi } from "vitest"

import { createPortableRedisKeyLister } from "../src/runtime/redis-shared.ts"

it("follows each returned SCAN cursor while deleting pages across server instances", async () => {
  const remaining = new Set(["m", "n", "a", "b"])
  const scan = vi.fn(async (cursor: string): Promise<[string, string[]]> => {
    if (cursor === "1") return ["0", ["a", "b"].filter(key => remaining.has(key))]
    return remaining.has("m") ? ["1", ["m", "n"]] : ["0", ["n", "a", "b"].filter(key => remaining.has(key))]
  })
  const keys: string[] = []
  let cursor: string | undefined
  for (let pageNumber = 0; pageNumber < 10; pageNumber++) {
    const list = createPortableRedisKeyLister("Redis", scan)
    const page = await list({ limit: 1, ...(cursor ? { cursor } : {}) })
    expect(page.keys.length).toBeLessThanOrEqual(1)
    keys.push(...page.keys)
    for (const key of page.keys) remaining.delete(key)
    cursor = page.cursor
    if (!cursor) break
  }
  expect(remaining.size).toBe(0)
  expect(keys.sort()).toEqual(["a", "b", "m", "n"])
  expect(scan.mock.calls.map(([position]) => position)).toEqual(["0", "1"])
})

it("refills a page from SCAN when saved overflow is smaller than limit", async () => {
  const scan = vi.fn(async (cursor: string): Promise<[string, string[]]> => {
    if (cursor === "0") return ["1", ["a", "b", "c"]]
    if (cursor === "1") return ["0", ["d"]]
    throw new Error(`Unexpected cursor: ${cursor}`)
  })
  const list = createPortableRedisKeyLister("Redis", scan)

  const page1 = await list({ limit: 2 })
  expect(page1.keys).toEqual(["a", "b"])
  expect(page1.cursor).toBeDefined()

  const page2 = await list({ limit: 2, cursor: page1.cursor })
  expect(page2.keys).toEqual(["c", "d"])
  expect(page2.cursor).toBeUndefined()
  expect([...page1.keys, ...page2.keys]).toEqual(["a", "b", "c", "d"])
  expect(scan.mock.calls.map(([position]) => position)).toEqual(["0", "1"])
})

it("escalates SCAN COUNT up to 10_000 on sparse prefix scans and terminates on cursor 0", async () => {
  const counts: number[] = []
  const total = 40_000
  const hits = new Set([1200, 15_000, 39_999])
  const scan = vi.fn(async (cursor: string, _match: string, count: number): Promise<[string, string[]]> => {
    counts.push(count)
    const start = Number(cursor)
    const end = Math.min(start + count, total)
    const matched: string[] = []
    for (let i = start; i < end; i++) {
      if (hits.has(i)) matched.push(`rare:${i}`)
    }
    return [end >= total ? "0" : String(end), matched]
  })
  const list = createPortableRedisKeyLister("Redis", scan)

  const page = await list({ limit: 10, prefix: "rare:" })
  expect(page).toEqual({ keys: ["rare:1200", "rare:15000", "rare:39999"] })
  expect(counts).toEqual([1000, 2000, 4000, 8000, 10_000, 10_000, 10_000])
})

it("slices exact limit and preserves overflow across pages when escalated SCAN returns extra keys", async () => {
  const scan = vi.fn(async (cursor: string): Promise<[string, string[]]> => {
    if (cursor === "0") return ["1", ["k5", "k1", "k3", "k1", "k2"]]
    if (cursor === "1") return ["0", ["k4", "k4"]]
    throw new Error(`Unexpected cursor: ${cursor}`)
  })
  const list = createPortableRedisKeyLister("Redis", scan)

  const page1 = await list({ limit: 2 })
  expect(page1.keys).toEqual(["k1", "k2"])
  expect(page1.cursor).toBeDefined()
  expect(scan).toHaveBeenCalledTimes(1)
  expect(scan).toHaveBeenCalledWith("0", "*", 100)

  const page2 = await list({ limit: 2, cursor: page1.cursor })
  expect(page2.keys).toEqual(["k3", "k5"])
  expect(page2.cursor).toBeDefined()
  expect(scan).toHaveBeenCalledTimes(1)

  const page3 = await list({ limit: 2, cursor: page2.cursor })
  expect(page3.keys).toEqual(["k4"])
  expect(page3.cursor).toBeUndefined()
  expect(scan).toHaveBeenCalledTimes(2)
})

it("rejects a repeated non-zero SCAN cursor instead of looping forever", async () => {
  const scan = vi.fn(async (): Promise<[string, string[]]> => ["42", []])
  const list = createPortableRedisKeyLister("Redis", scan)

  await expect(list({ limit: 5, prefix: "rare:" })).rejects.toMatchObject({ code: "KV_PROVIDER_INVALID_RESPONSE" })
  expect(scan).toHaveBeenCalledTimes(2)
})
