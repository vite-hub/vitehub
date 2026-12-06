import { fileURLToPath } from "node:url"

import { build } from "esbuild"
import { Miniflare } from "miniflare"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const source = (path: string) => fileURLToPath(new URL(`../src/${path}`, import.meta.url))

const worker = `
import { durableObjectRateLimitDriver, rateLimitDurableObject } from ${JSON.stringify(source("drivers/durable-object.ts"))}
export { ViteHubRateLimit } from ${JSON.stringify(source("runtime/cloudflare-counter.ts"))}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const input = { key: url.searchParams.get("key"), limit: Number(url.searchParams.get("limit")), name: "api", token: url.searchParams.get("token") ?? undefined, windowMs: 60_000 }
    const driver = durableObjectRateLimitDriver({ binding: env.VITEHUB_RATE_LIMIT })
    if (url.pathname === "/windows") return Response.json(await rateLimitDurableObject(env.VITEHUB_RATE_LIMIT, undefined, "api", input.key).windows())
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

async function call(path: string, key: string, limit = 5, token = ""): Promise<unknown> {
  const response = await miniflare.dispatchFetch(`http://localhost/${path}?key=${encodeURIComponent(key)}&limit=${limit}${token && `&token=${token}`}`)
  return await response.json()
}

describe("the ViteHubRateLimit Durable Object in workerd", { timeout: 60_000 }, () => {
  it("admits exactly the limit of 40 parallel requests", async () => {
    const results = await Promise.all(Array.from({ length: 40 }, async () => await call("consume", "parallel")))
    expect(results.filter(result => (result as { allowed: boolean }).allowed)).toHaveLength(5)
    expect(await call("peek", "parallel")).toEqual({ resetAt: expect.any(Number), used: 40 })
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
})
