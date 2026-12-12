import { describe, expect, it } from "vitest"

import { createCompressor, notModified } from "../src/index.node.ts"

const url = "https://app.example/api/downloads/vite"

describe("notModified", () => {
  it("answers a matching GET or HEAD with a bodiless 304 that carries the tag and extra headers", () => {
    const etag = 'W/"vite-2026-12-05"'
    for (const method of ["GET", "HEAD"]) {
      const out = notModified(new Request(url, { method, headers: { "if-none-match": etag } }), etag, { headers: { "cache-control": "max-age=60" } })
      expect(out?.status).toBe(304)
      expect(out?.body).toBeNull()
      expect(out?.headers.get("etag")).toBe(etag)
      expect(out?.headers.get("cache-control")).toBe("max-age=60")
    }
  })

  it("matches by weak comparison, in a list, and on the wildcard", () => {
    const etag = '"v2"'
    for (const condition of ['W/"v2"', '"v1", "v2"', "*"]) {
      expect(notModified(new Request(url, { headers: { "if-none-match": condition } }), etag)?.status).toBe(304)
    }
  })

  it("returns undefined without a condition, on a different tag, or for an unsafe method", () => {
    expect(notModified(new Request(url), '"v2"')).toBeUndefined()
    expect(notModified(new Request(url, { headers: { "if-none-match": '"v1"' } }), '"v2"')).toBeUndefined()
    expect(notModified(new Request(url, { method: "POST", headers: { "if-none-match": '"v2"' } }), '"v2"')).toBeUndefined()
  })

  it("throws on a value that is not a quoted entity-tag", () => {
    expect(() => notModified(new Request(url), "v2")).toThrow(/entity-tag/)
    expect(() => notModified(new Request(url), '"a"b"')).toThrow(/entity-tag/)
  })

  it("matches the tag the compressor weakened on an encoded response", async () => {
    const etag = '"vite-2026-12-05"'
    const body = JSON.stringify({ downloads: Array.from({ length: 400 }, (_, day) => day) })
    const first = await createCompressor().respond(
      new Request(url, { headers: { "accept-encoding": "gzip" } }),
      new Response(body, { headers: { "content-type": "application/json", etag } }),
    )
    const sent = first.headers.get("etag")
    expect(first.headers.get("content-encoding")).toBe("gzip")
    expect(sent).toBe(`W/${etag}`)
    expect(notModified(new Request(url, { headers: { "if-none-match": sent! } }), etag)?.status).toBe(304)
  })

  it("keeps the same cache metadata on a gzip 200 and an early 304", async () => {
    const etag = 'W/"vite-2026-12-05"'
    const headers = { "cache-control": "max-age=3600", vary: "Accept-Encoding" }
    const compressor = createCompressor()
    const initialRequest = new Request(url, { headers: { "accept-encoding": "gzip" } })
    const first = await compressor.respond(initialRequest, Response.json({ downloads: Array.from({ length: 400 }, (_, day) => day) }, { headers: { ...headers, etag } }))
    expect(first.headers.get("content-encoding")).toBe("gzip")
    const request = new Request(url, { headers: { "accept-encoding": "gzip", "if-none-match": etag } })
    const early = notModified(request, etag, { headers })!
    const result = await compressor.respond(request, early)
    expect(result.status).toBe(304)
    expect(result.body).toBeNull()
    for (const header of ["etag", "vary", "cache-control"]) {
      expect(result.headers.get(header)).toBe(first.headers.get(header))
    }
  })
})
