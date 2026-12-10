import { createServer } from "node:http"
import type { AddressInfo } from "node:net"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { createBundledVercelBlobDriver } from "../src/drivers/vercel-bundled.ts"
import { createBlobStorage } from "../src/storage.ts"

const requested: URLSearchParams[] = []
let pathnames = ["a.txt", "b.txt", "c.txt"]
const server = createServer((request, response) => {
  const params = new URL(request.url ?? "/", "http://localhost").searchParams
  requested.push(params)
  const limit = Number(params.get("limit") ?? 1000)
  const start = Number(params.get("cursor") ?? 0)
  const page = pathnames.slice(start, start + limit)
  const hasMore = start + page.length < pathnames.length
  response.setHeader("content-type", "application/json")
  response.end(JSON.stringify({
    blobs: page.map(pathname => ({ downloadUrl: `https://store.test/${pathname}?download=1`, etag: "\"etag\"", pathname, size: 1, uploadedAt: new Date(0).toISOString(), url: `https://store.test/${pathname}` })),
    ...(params.get("mode") === "folded" ? { folders: ["docs/nested/"] } : {}),
    hasMore,
    ...(hasMore ? { cursor: String(start + page.length) } : {}),
  }))
})
const previousApiUrl = process.env.VERCEL_BLOB_API_URL

beforeAll(async () => {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  process.env.VERCEL_BLOB_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  if (previousApiUrl === undefined) delete process.env.VERCEL_BLOB_API_URL
  else process.env.VERCEL_BLOB_API_URL = previousApiUrl
  await new Promise(resolve => server.close(resolve))
})

describe("Vercel Blob list({ limit: 0 })", () => {
  it("returns an empty page, as the fs driver does", async () => {
    const storage = createBlobStorage(createBundledVercelBlobDriver({ access: "public", driver: "vercel", token: "vercel_blob_rw_store_secret" }), "default")

    const [error, page] = await storage.list({ limit: 0 })
    expect(error).toBeUndefined()
    expect(page).toMatchObject({ folders: [], items: [] })
    expect(requested.at(-1)?.get("limit")).toBe("1")

    expect(page?.cursor).toBeTruthy()
    const [firstError, first] = await storage.list({ cursor: page?.cursor, limit: 1 })
    expect(firstError).toBeUndefined()
    expect(first?.items.map(blob => blob.pathname)).toEqual(["a.txt"])
    const [probeError, probe] = await storage.list({ cursor: first?.cursor, limit: 0 })
    expect(probeError).toBeUndefined()
    expect(probe?.cursor).toBe(first?.cursor)
    const [secondError, second] = await storage.list({ cursor: probe?.cursor, limit: 1 })
    expect(secondError).toBeUndefined()
    expect(second?.items.map(blob => blob.pathname)).toEqual(["b.txt"])

    pathnames = []
    const [emptyError, emptyPage] = await storage.list({ limit: 0 })
    expect(emptyError).toBeUndefined()
    expect(emptyPage).toMatchObject({ cursor: null, folders: [], items: [] })
    const [folderError, folderPage] = await storage.list({ folded: true, prefix: "docs/", limit: 0 })
    expect(folderError).toBeUndefined()
    expect(folderPage).toMatchObject({ items: [], folders: ["docs/nested/"] })
  })
})

describe("Vercel Blob downloadTimeout", () => {
  it("rejects a bare number with RUNTIME_DURATION_INVALID", () => {
    const options = { driver: "vercel", downloadTimeout: 5000 } as unknown as Parameters<typeof createBundledVercelBlobDriver>[0]
    expect(() => createBundledVercelBlobDriver(options)).toThrow(expect.objectContaining({ code: "RUNTIME_DURATION_INVALID" }))
  })
})
