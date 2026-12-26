import { fileURLToPath } from "node:url"

import { build } from "esbuild"
import { Miniflare } from "miniflare"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const source = (path: string) => fileURLToPath(new URL(`../src/${path}`, import.meta.url))

const worker = `
import { durableObjectRateLimitDriver, rateLimitDurableObject } from ${JSON.stringify(source("drivers/durable-object.ts"))}
import { ViteHubRateLimit as Counter } from ${JSON.stringify(source("runtime/cloudflare-counter.ts"))}

export class ViteHubRateLimit extends Counter {
  async storage() {
    const tables = this.ctx.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 4) <> '_cf_'").toArray().map(row => row.name)
    return { alarm: await this.ctx.storage.getAlarm(), tables }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const input = { algorithm: url.searchParams.get("algorithm") ?? "fixed-window", cost: Number(url.searchParams.get("cost") ?? 1), key: url.searchParams.get("key"), limit: Number(url.searchParams.get("limit")), name: "api", token: url.searchParams.get("token") ?? undefined, windowMs: Number(url.searchParams.get("window") ?? 60_000) }
    const driver = durableObjectRateLimitDriver({ binding: env.VITEHUB_RATE_LIMIT })
    if (url.pathname === "/windows") return Response.json(await rateLimitDurableObject(env.VITEHUB_RATE_LIMIT, undefined, "api", input.key).windows())
    if (url.pathname === "/storage") return Response.json(await rateLimitDurableObject(env.VITEHUB_RATE_LIMIT, undefined, "api", input.key).storage())
    const [error, result] = await driver[url.pathname.slice(1)](input)
    return Response.json(error ? { error: error.code } : result ?? null)
  },
}
`

let miniflare: Miniflare

beforeAll(async () => {
  const bundle = await build({
    bundle: true,
    conditions: ["workerd", "worker", "browser"],
    external: ["cloudflare:workers"],
    format: "esm",
    platform: "neutral",
    stdin: { contents: worker, loader: "js", resolveDir: fileURLToPath(new URL(".", import.meta.url)) },
    write: false,
  })
  miniflare = new Miniflare({
    compatibilityDate: "2026-07-14",
    compatibilityFlags: ["nodejs_compat"],
    durableObjects: { VITEHUB_RATE_LIMIT: { className: "ViteHubRateLimit", useSQLite: true } },
    modules: true,
    script: bundle.outputFiles[0]!.text,
  })
  await miniflare.ready
}, 120_000)

afterAll(async () => {
  await miniflare?.dispose()
})

let firstWindowEnd: number

beforeEach(() => {
  firstWindowEnd = Date.now() + 120_000
})

async function call(path: string, key: string, limit = 5, token = "", window = firstWindowEnd, algorithm = "fixed-window"): Promise<unknown> {
  const response = await miniflare.dispatchFetch(`http://localhost/${path}?key=${encodeURIComponent(key)}&limit=${limit}&window=${window}&algorithm=${algorithm}${token && `&token=${encodeURIComponent(token)}`}`)
  return await response.json()
}

describe("the ViteHubRateLimit Durable Object in workerd", { timeout: 60_000 }, () => {
  it("admits exactly the limit of 40 parallel requests", async () => {
    const results = await Promise.all(Array.from({ length: 40 }, async () => await call("consume", "parallel")))
    expect(results.filter(result => (result as { allowed: boolean }).allowed)).toHaveLength(5)
    expect(await call("peek", "parallel")).toEqual({ remaining: 0, resetAt: expect.any(Number), used: 40 })
  })

  it("keeps one counter for each key", async () => {
    await Promise.all([call("consume", "a", 1), call("consume", "a", 1), call("consume", "b", 1)])
    expect(await call("peek", "a", 1)).toMatchObject({ used: 2 })
    expect(await call("peek", "b", 1)).toMatchObject({ used: 1 })
  })

  it("refunds into the window that admitted the request and resets the key", async () => {
    const first = await call("consume", "refund", 1) as { refundToken: string }
    await expect(call("consume", "refund", 1)).resolves.toMatchObject({ allowed: false })
    await call("refund", "refund", 1, first.refundToken)
    await expect(call("consume", "refund", 1)).resolves.toMatchObject({ allowed: true, used: 2 })

    await call("reset", "refund", 1)
    expect(await call("windows", "refund", 1)).toEqual([])
    await expect(call("consume", "refund", 1)).resolves.toMatchObject({ allowed: true })
  })

  it("deletes all storage of a key when the alarm finds no live window", async () => {
    const window = 3_000
    expect(await call("storage", "idle", 2, "", window)).toEqual({ alarm: null, tables: [] })
    await new Promise(resolve => setTimeout(resolve, window - Date.now() % window + 100))
    await expect(call("consume", "idle", 2, "", window)).resolves.toMatchObject({ allowed: true, used: 1 })
    expect(await call("storage", "idle", 2, "", window)).toEqual({ alarm: expect.any(Number), tables: ["windows"] })

    await vi.waitFor(async () => {
      expect(await call("storage", "idle", 2, "", window)).toEqual({ alarm: null, tables: [] })
    }, { interval: 100, timeout: 15_000 })
    await expect(call("consume", "idle", 2, "", window)).resolves.toMatchObject({ allowed: true, used: 1 })
  })

  it("enforces exact sliding-window counts, refund, reset, and alarm cleanup in workerd SQLite", async () => {
    const results = await Promise.all(Array.from({ length: 40 }, async () => await call("consume", "sliding-parallel", 5, "", 60_000, "sliding-window")))
    const allowed = results.filter(result => (result as { allowed: boolean }).allowed) as { refundToken: string }[]
    expect(allowed).toHaveLength(5)
    expect(await call("peek", "sliding-parallel", 5, "", 60_000, "sliding-window")).toEqual({ remaining: 0, resetAt: expect.any(Number), used: 40 })
    expect(await call("windows", "sliding-parallel", 5, "", 60_000, "sliding-window")).toEqual([
      expect.objectContaining({ admitted: 5, limit: 5, rejected: 35, windowMs: 60_000 }),
    ])

    await call("refund", "sliding-parallel", 5, allowed[0]!.refundToken, 60_000, "sliding-window")
    await expect(call("consume", "sliding-parallel", 5, "", 60_000, "sliding-window")).resolves.toMatchObject({ allowed: true, remaining: 0 })

    await call("reset", "sliding-parallel", 5, "", 60_000, "sliding-window")
    expect(await call("windows", "sliding-parallel", 5, "", 60_000, "sliding-window")).toEqual([])

    const window = 3_000
    await expect(call("consume", "sliding-idle", 2, "", window, "sliding-window")).resolves.toMatchObject({ allowed: true, used: 1 })
    expect(await call("storage", "sliding-idle", 2, "", window, "sliding-window")).toEqual({ alarm: expect.any(Number), tables: ["sliding_windows", "sliding_hits"] })

    await vi.waitFor(async () => {
      expect(await call("storage", "sliding-idle", 2, "", window, "sliding-window")).toEqual({ alarm: null, tables: [] })
    }, { interval: 100, timeout: 15_000 })
    await expect(call("consume", "sliding-idle", 2, "", window, "sliding-window")).resolves.toMatchObject({ allowed: true, used: 1 })
  })
})
