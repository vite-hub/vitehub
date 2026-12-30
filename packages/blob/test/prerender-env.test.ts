import { existsSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, expect, it, vi } from "vitest"

import type { BlobOptions } from "../src/types.ts"

let directory: string
beforeEach(async () => {
  vi.resetModules()
  directory = await mkdtemp(join(process.env.TMPDIR || tmpdir(), "vitehub-blob-prerender-env-"))
  vi.spyOn(process, "cwd").mockReturnValue(directory)
})
afterEach(async () => {
  vi.restoreAllMocks()
  delete process.env.VITEHUB_PRERENDER_BLOB
  await rm(directory, { force: true, recursive: true })
})

async function putWhilePrerendering(options: BlobOptions): Promise<unknown> {
  const { hubBlob } = await import("../src/vite.ts")
  Object.assign(process.env, hubBlob(options).vitehub.frameworkPrerenderEnv())
  const { blob } = await import("../src/runtime/storage.ts")
  const [error] = await blob.put("notes/hello.txt", "hello")
  return error
}

it("reads the folder of the app's filesystem store while a framework prerenders in plain Node", async () => {
  expect(await putWhilePrerendering({ driver: "fs", base: ".custom-blob" })).toBeUndefined()
  expect(existsSync(join(directory, ".custom-blob/notes/hello.txt"))).toBe(true)
  expect(await putWhilePrerendering({ driver: "fs", base: ".second-blob" })).toBeUndefined()
  expect(existsSync(join(directory, ".second-blob/notes/hello.txt"))).toBe(true)
  expect(existsSync(join(directory, ".vitehub"))).toBe(false)
})

it("reads the local folder in place of a hosted store, and never the hosted store", async () => {
  const fetched = vi.spyOn(globalThis, "fetch")
  expect(await putWhilePrerendering({ driver: "cloudflare", binding: "MEDIA" })).toBeUndefined()
  expect(existsSync(join(directory, ".vitehub/data/blob/notes/hello.txt"))).toBe(true)
  expect(fetched).not.toHaveBeenCalled()
})

it("rejects stores that share a folder only during prerender", async () => {
  const { hubBlob } = await import("../src/vite.ts")
  const plugin = hubBlob({ stores: {
    default: { driver: "cloudflare", binding: "MEDIA" },
    archive: { driver: "fs", base: ".vitehub/data/blob" },
  } })
  expect(() => plugin.vitehub.frameworkPrerenderEnv()).toThrow(expect.objectContaining({ code: "BLOB_STORES_SHARE_LOCATION" }))
})
