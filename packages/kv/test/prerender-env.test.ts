import { existsSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, expect, it, vi } from "vitest"

let directory: string
beforeEach(async () => {
  vi.resetModules()
  directory = await mkdtemp(join(process.env.TMPDIR || tmpdir(), "vitehub-kv-prerender-env-"))
  vi.spyOn(process, "cwd").mockReturnValue(directory)
  process.env.VITEHUB_HOST = "cloudflare"
})
afterEach(async () => {
  vi.restoreAllMocks()
  delete process.env.VITEHUB_HOST
  delete process.env.VITEHUB_PRERENDER
  await rm(directory, { force: true, recursive: true })
})

it("reads the local folder of a Cloudflare store while a framework prerenders in plain Node", async () => {
  process.env.VITEHUB_PRERENDER = "1"
  const { disposeKVStores, kv } = await import("../src/runtime/storage.ts")
  try {
    expect(await kv.set("visits", 3)).toEqual([undefined, undefined])
    expect(await kv.get("visits")).toEqual([undefined, 3])
    expect(existsSync(join(directory, ".vitehub/data/kv-cloudflare/KV"))).toBe(true)
  }
  finally {
    await disposeKVStores()
  }
})

it("asks for the binding of a Cloudflare store outside a prerender", async () => {
  const { disposeKVStores, kv } = await import("../src/runtime/storage.ts")
  try {
    const [error] = await kv.get("visits")
    expect(error).toMatchObject({ code: "KV_OPERATION_FAILED" })
    expect(existsSync(join(directory, ".vitehub"))).toBe(false)
  }
  finally {
    await disposeKVStores()
  }
})
