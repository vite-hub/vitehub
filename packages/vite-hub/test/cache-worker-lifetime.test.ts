import { fileURLToPath } from "node:url"

import { build } from "esbuild"
import { Miniflare } from "miniflare"
import { afterAll, beforeAll, expect, it } from "vitest"

const fixture = (file: string) => fileURLToPath(new URL(`./fixtures/cache-worker/${file}`, import.meta.url))

let worker: Miniflare

async function call(name: string): Promise<string> {
  const response = await worker.dispatchFetch(`http://localhost/${name}`)
  expect(response.status).toBe(200)
  return await response.text()
}

async function storedAfterTheWrite(name: string): Promise<number> {
  await new Promise(done => setTimeout(done, 600))
  const keys = await (await worker.dispatchFetch("http://localhost/stored")).json() as string[]
  return keys.filter(key => key.includes(name)).length
}

beforeAll(async () => {
  const { outputFiles } = await build({
    alias: { "nitro/cache": fixture("nitro-cache.ts"), "nitro/kv": fixture("nitro-kv.ts") },
    bundle: true,
    conditions: ["workerd", "worker"],
    entryPoints: [fixture("worker.ts")],
    external: ["cloudflare:workers", "node:*"],
    format: "esm",
    logLevel: "silent",
    platform: "neutral",
    mainFields: ["module", "main"],
    write: false,
  })
  worker = new Miniflare({
    compatibilityDate: "2026-04-20",
    compatibilityFlags: ["nodejs_compat"],
    modules: true,
    script: outputFiles[0]!.text,
  })
  await worker.ready
}, 60_000)

afterAll(async () => {
  await worker?.dispose()
})

it.each(["plain", "tagged"])("stores the value of a call without an event after the Worker sends the response (%s)", async (name) => {
  expect(await call(name)).toBe("run 1")
  expect(await storedAfterTheWrite(name)).toBe(1)
  expect(await call(name)).toBe("run 1")
}, 30_000)

it("stores the new value of a stale entry after the Worker sends the response", async () => {
  expect(await call("stale")).toBe("run 1")
  await new Promise(done => setTimeout(done, 1300))
  expect(await call("stale")).toBe("run 1")
  expect(await storedAfterTheWrite("stale")).toBe(1)
  expect(await call("stale")).toBe("run 2")
}, 30_000)

it("fails a call made while the Worker module loads with the error of workerd", async () => {
  expect(await call("early")).toContain("Disallowed operation called within global scope")
}, 30_000)

it("rejects options that ocache cannot hash when the function is defined", async () => {
  expect(await call("deep")).toContain("Cannot hash a value nested deeper than 128 levels")
}, 30_000)
