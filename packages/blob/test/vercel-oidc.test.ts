import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, expect, it, vi } from "vitest"

import { createDriver } from "@vite-hub/blob/drivers/vercel"

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it("authenticates the published Vercel driver with OIDC without a read-write token", async () => {
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")
  const token = `e30.${payload}.signature`
  vi.stubEnv("VERCEL_OIDC_TOKEN", token)
  vi.stubEnv("BLOB_STORE_ID", "store_oidc")
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", undefined)
  const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ blobs: [], hasMore: false }))
  vi.stubGlobal("fetch", fetchImpl)
  const driver = createDriver({ access: "public", driver: "vercel" })

  await expect(driver.list({})).resolves.toMatchObject({ cursor: null, folders: [], items: [] })

  expect(fetchImpl).toHaveBeenCalledOnce()
  const headers = new Headers(fetchImpl.mock.calls[0]![1]?.headers)
  expect(headers.get("authorization")).toBe(`Bearer ${token}`)
  expect(headers.get("x-vercel-blob-store-id")).toBe("oidc")
})

it("reads the OIDC token of a Vercel Daemon from VERCEL_OIDC_TOKEN_FILE for each call", async () => {
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")
  const directory = await mkdtemp(join(tmpdir(), "vitehub-blob-oidc-"))
  const tokenFile = join(directory, "token")
  await writeFile(tokenFile, `e30.${payload}.first\n`)
  vi.stubEnv("VERCEL_OIDC_TOKEN", undefined)
  vi.stubEnv("VERCEL_OIDC_TOKEN_FILE", tokenFile)
  vi.stubEnv("BLOB_STORE_ID", "store_oidc")
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", undefined)
  const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ blobs: [], hasMore: false }))
  vi.stubGlobal("fetch", fetchImpl)
  const driver = createDriver({ access: "public", driver: "vercel" })

  await driver.list({})
  await writeFile(tokenFile, `e30.${payload}.second\n`)
  await driver.list({})

  expect(fetchImpl.mock.calls.map(call => new Headers(call[1]?.headers).get("authorization"))).toEqual([`Bearer e30.${payload}.first`, `Bearer e30.${payload}.second`])
  await rm(directory, { force: true, recursive: true })
})
