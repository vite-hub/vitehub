import { readFileSync } from "node:fs"
import { join } from "node:path"
import { brotliDecompressSync, gunzipSync } from "node:zlib"

import { describe, expect, it, onTestFinished, vi } from "vitest"

import { serveConsolePageAsset, serveHostedComments } from "../src/assets.ts"
import { consolePageAssetFiles, readConsoleAssets, viteHubPackageRoot } from "../src/assets-build.ts"
import { consoleExampleOrigin } from "./support/database.ts"

const assets = readConsoleAssets()
const root = viteHubPackageRoot()
const get = (path: string, method = "GET", headers?: Record<string, string>) => new Request(`${consoleExampleOrigin}${path}`, { headers, method })

describe("the Console page tools files", () => {
  it.each(Object.keys(consolePageAssetFiles))("serve %s at a URL of its content, cached for a year", async (file) => {
    const asset = assets.page[file]
    expect(asset).toBeDefined()
    const moved = serveConsolePageAsset(get(`/page/${assets.version}/${file}?base=%2Fportal`), assets)
    expect(moved.status).toBe(307)
    expect(moved.headers.get("location")).toBe(`/page/${assets.version}/${asset?.hash}/${file}?base=%2Fportal`)
    expect(moved.headers.get("cache-control")).toBe("public, max-age=300")
    expect(moved.headers.get("access-control-allow-origin")).toBe("*")

    const response = serveConsolePageAsset(get(moved.headers.get("location") ?? ""), assets)
    expect(response.status).toBe(200)
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "access-control-allow-origin": "*",
      "cache-control": "public, max-age=31536000, immutable",
      "content-type": "text/javascript; charset=utf-8",
      "cross-origin-resource-policy": "cross-origin",
      "x-content-type-options": "nosniff",
    })
    expect(await response.text()).toBe(readFileSync(join(root, consolePageAssetFiles[file as keyof typeof consolePageAssetFiles]), "utf8"))
  })

  it("move an old content URL or another version to the current content, without a cache", () => {
    const hash = assets.page["page-tool.js"]?.hash
    for (const path of [`/page/${assets.version}/0123456789abcdef/page-tool.js`, "/page/0.0.1/page-tool.js", `/page/0.0.1/${hash}/page-tool.js`]) {
      const response = serveConsolePageAsset(get(path), assets)
      expect(response.status, path).toBe(307)
      expect(response.headers.get("location")).toBe(`/page/${assets.version}/${hash}/page-tool.js`)
      expect(response.headers.get("cache-control")).toBe("no-store")
    }
  })

  it("serve only the page tools files", () => {
    for (const path of [`/page/${assets.version}/loader.js`, `/page/${assets.version}/__proto__`, "/page/page-tool.js", `/page/${assets.version}/a/b/page-tool.js`]) {
      expect(serveConsolePageAsset(get(path), assets).status, path).toBe(404)
    }
    expect(serveConsolePageAsset(get(`/page/${assets.version}/page-tool.js`, "POST"), assets).status).toBe(405)
  })

  it("compress page tools files for br and gzip and negotiate Accept-Encoding weights", async () => {
    const asset = assets.page["page-tool.js"]!
    const path = `/page/${assets.version}/${asset.hash}/page-tool.js`

    const raw = serveConsolePageAsset(get(path), assets)
    expect(raw.headers.get("content-encoding")).toBeNull()
    expect(raw.headers.get("vary")).toBe("Accept-Encoding")
    expect(raw.headers.get("etag")).toBe(`"${asset.hash}"`)

    const br = serveConsolePageAsset(get(path, "GET", { "accept-encoding": "gzip, deflate, br" }), assets)
    expect(br.status).toBe(200)
    expect(br.headers.get("content-encoding")).toBe("br")
    expect(br.headers.get("vary")).toBe("Accept-Encoding")
    expect(br.headers.get("etag")).toBe(`"${asset.hash}-br"`)
    const brBytes = Buffer.from(await br.arrayBuffer())
    expect(br.headers.get("content-length")).toBe(String(brBytes.byteLength))
    expect(brBytes.byteLength).toBeLessThan(Buffer.byteLength(asset.source))
    expect(brotliDecompressSync(brBytes).toString("utf8")).toBe(asset.source)

    const gz = serveConsolePageAsset(get(path, "GET", { "accept-encoding": "br;q=0, gzip;q=1" }), assets)
    expect(gz.status).toBe(200)
    expect(gz.headers.get("content-encoding")).toBe("gzip")
    expect(gz.headers.get("etag")).toBe(`"${asset.hash}-gzip"`)
    const gzBytes = Buffer.from(await gz.arrayBuffer())
    expect(gz.headers.get("content-length")).toBe(String(gzBytes.byteLength))
    expect(gzBytes.byteLength).toBeLessThan(Buffer.byteLength(asset.source))
    expect(gunzipSync(gzBytes).toString("utf8")).toBe(asset.source)

    const weighted = serveConsolePageAsset(get(path, "GET", { "accept-encoding": "br;q=0.5, gzip;q=1.0" }), assets)
    expect(weighted.headers.get("content-encoding")).toBe("gzip")

    const refused = serveConsolePageAsset(get(path, "GET", { "accept-encoding": "br;q=0, gzip;q=0" }), assets)
    expect(refused.headers.get("content-encoding")).toBeNull()
    expect(refused.headers.get("etag")).toBe(`"${asset.hash}"`)

    const head = serveConsolePageAsset(get(path, "HEAD", { "accept-encoding": "br" }), assets)
    expect(head.status).toBe(200)
    expect(head.headers.get("content-encoding")).toBe("br")
    expect(head.headers.get("content-length")).toBe(String(brBytes.byteLength))
    expect(await head.arrayBuffer()).toHaveProperty("byteLength", 0)
  })

  it("answer 304 Not Modified when If-None-Match matches the representation ETag", () => {
    const asset = assets.page["account.js"]!
    const path = `/page/${assets.version}/${asset.hash}/account.js`
    const br = serveConsolePageAsset(get(path, "GET", { "accept-encoding": "br" }), assets)
    const etag = br.headers.get("etag")!

    for (const inm of [etag, `W/${etag}`, `"other", ${etag}`, "*"]) {
      const cached = serveConsolePageAsset(get(path, "GET", { "accept-encoding": "br", "if-none-match": inm }), assets)
      expect(cached.status, inm).toBe(304)
      expect(cached.headers.get("etag")).toBe(etag)
      expect(cached.headers.get("vary")).toBe("Accept-Encoding")
      expect(cached.headers.get("cache-control")).toBe("public, max-age=31536000, immutable")
      expect(cached.headers.get("access-control-allow-origin")).toBe("*")
    }

    const wrongEncoding = serveConsolePageAsset(get(path, "GET", { "accept-encoding": "gzip", "if-none-match": etag }), assets)
    expect(wrongEncoding.status).toBe(200)
    expect(wrongEncoding.headers.get("content-encoding")).toBe("gzip")
  })
})

describe("hosted Comments asset compression and caching", () => {
  it.each(["/hosted-comments.js", "/hosted-comments/frame.js", "/hosted-comments/tools.js"])("compresses %s and answers 304 on matching ETag", async (path) => {
    const expected = assets.hostedComments[path.slice(1)]!
    const br = serveHostedComments(get(path, "GET", { "accept-encoding": "br, gzip" }), assets)
    expect(br.status).toBe(200)
    expect(br.headers.get("content-encoding")).toBe("br")
    expect(br.headers.get("vary")).toBe("Accept-Encoding")
    const etag = br.headers.get("etag")
    expect(etag).toMatch(/^"[0-9a-f]{16}-br"$/)
    const brBytes = Buffer.from(await br.arrayBuffer())
    expect(brBytes.byteLength).toBeLessThan(Buffer.byteLength(expected))
    expect(brotliDecompressSync(brBytes).toString("utf8")).toBe(expected)

    const cached = serveHostedComments(get(path, "GET", { "accept-encoding": "br", "if-none-match": etag ?? "" }), assets)
    expect(cached.status).toBe(304)
    expect(cached.headers.get("etag")).toBe(etag)
    expect(cached.headers.get("cache-control")).toBe("public, max-age=300")

    const gz = serveHostedComments(get(path, "GET", { "accept-encoding": "gzip" }), assets)
    expect(gz.status).toBe(200)
    expect(gz.headers.get("content-encoding")).toBe("gzip")
    expect(gunzipSync(Buffer.from(await gz.arrayBuffer())).toString("utf8")).toBe(expected)
  })

  it("falls back to uncompressed responses with ETag when node:zlib is unavailable", async () => {
    const freshAssets = { ...assets }
    const spy = vi.spyOn(process, "getBuiltinModule").mockReturnValue(undefined)
    onTestFinished(() => spy.mockRestore())
    const response = serveHostedComments(get("/hosted-comments.js", "GET", { "accept-encoding": "br, gzip" }), freshAssets)
    expect(response.status).toBe(200)
    expect(response.headers.get("content-encoding")).toBeNull()
    expect(response.headers.get("vary")).toBe("Accept-Encoding")
    const etag = response.headers.get("etag")
    expect(etag).toMatch(/^"[0-9a-f]{16}"$/)
    expect(await response.text()).toBe(assets.hostedComments["hosted-comments.js"])

    const cached = serveHostedComments(get("/hosted-comments.js", "GET", { "accept-encoding": "br", "if-none-match": etag ?? "" }), freshAssets)
    expect(cached.status).toBe(304)
  })
})
