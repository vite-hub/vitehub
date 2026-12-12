import { existsSync } from "node:fs"
import { readdir, readFile } from "node:fs/promises"
import { request as httpRequest } from "node:http"
import { join } from "node:path"
import { brotliDecompressSync, gunzipSync } from "node:zlib"

import { Miniflare } from "miniflare"
import { nitro } from "nitro/vite"
import { createBuilder, createServer } from "vite"
import { describe, expect, it } from "vitest"

import { vitehub } from "../src/index.ts"
import { startBuiltServer } from "./content-preview-fixture.ts"
import { createProject } from "./support/content-cms.ts"

import type { IncomingHttpHeaders } from "node:http"
import type { ViteHubOptions } from "../src/index.ts"

const payload = {
  items: Array.from({ length: 80 }, (_, index) => ({
    id: index,
    label: `vitehub-compress-item-${index}`,
  })),
}
const payloadJson = JSON.stringify(payload)
const publicScript = `export const asset = ${JSON.stringify("vitehub-static-asset-".repeat(160))}\n`
const publicPdf = `%PDF-1.7\n${"static document\n".repeat(160)}`

const fixtureFiles = {
  "public/app.js": publicScript,
  "public/report.pdf": publicPdf,
  "server/routes/__vitehub_fixture_ready.ts": "export default () => 'ok'\n",
  "server/routes/api/data.ts": [
    `const body = ${JSON.stringify(payloadJson)}`,
    "export default () => new Response(body, {",
    "  headers: {",
    "    'content-type': 'application/json',",
    "    'set-cookie': 'sid=1; HttpOnly',",
    "  },",
    "})",
    "",
  ].join("\n"),
  "server/routes/api/forward.ts": [
    "import { fetch as nitroFetch } from 'nitro/app'",
    "export default async (event) => {",
    "  const response = await nitroFetch('/api/data', { headers: event.req.headers })",
    "  const encoding = response.headers.get('content-encoding')",
    "  const data = await response.json()",
    "  return { encoding, itemCount: data.items.length, first: data.items[0] }",
    "}",
    "",
  ].join("\n"),
}

interface RawResponse {
  status: number | undefined
  headers: IncomingHttpHeaders
  body: Buffer
}

function sendRaw(target: { host?: string, port: number, path: string, headers?: Record<string, string> }): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: target.host ?? "127.0.0.1",
      port: target.port,
      path: target.path,
      method: "GET",
      headers: target.headers,
    }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk: Buffer | string) => chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk))
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
    })
    req.on("error", reject)
    req.end()
  })
}

async function buildApp(name: string, options: ViteHubOptions): Promise<string> {
  const root = await createProject({
    "package.json": JSON.stringify({ name, private: true, type: "module" }),
    ...fixtureFiles,
  })
  const builder = await createBuilder({
    cacheDir: `${root}.vite-cache`,
    configFile: false,
    logLevel: "silent",
    plugins: [vitehub(options), nitro()],
    root,
  })
  await builder.buildApp()
  return root
}

async function readJsBundleSources(dir: string): Promise<string> {
  const entries = (await readdir(dir, { recursive: true })).map(String)
  const files = entries.filter(file => file.endsWith(".mjs") || file.endsWith(".js"))
  const sources = await Promise.all(files.map(file => readFile(join(dir, file), "utf8")))
  return sources.join("\n")
}

function hasNodeZlibImport(source: string): boolean {
  return /(?:from\s+|import\(|require\()\s*["'](?:node:)?zlib["']/.test(source)
}

function headerList(value: string | string[] | undefined): string[] {
  if (value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

async function startCloudflareWorker(root: string): Promise<{ worker: Miniflare, port: number }> {
  const output = join(root, ".output/server")
  const modules = (await readdir(output, { recursive: true })).map(String).filter(file => file.endsWith(".mjs"))
  const worker = new Miniflare({
    compatibilityDate: "2026-04-20",
    compatibilityFlags: ["nodejs_compat", "nodejs_compat_do_not_populate_process_env"],
    host: "127.0.0.1",
    port: 0,
    modules: ["index.mjs", ...modules.filter(file => file !== "index.mjs")].map(file => ({
      path: join(output, file),
      type: "ESModule",
    })),
    modulesRoot: output,
  })
  const url = await worker.ready
  return { worker, port: Number(url.port) }
}

describe("compress across hosts and runtimes", () => {
  it("leaves static precompression off by default and wraps dynamic responses on built node-server", async () => {
    const root = await buildApp("compress-node-build", { compress: true })

    const generatedPlugin = await readFile(join(root, ".vitehub/nitro/request-policy.mjs"), "utf8")
    expect(generatedPlugin).toContain("runtime/install.node")

    const publicDir = join(root, ".output/public")
    expect(existsSync(join(publicDir, "app.js"))).toBe(true)
    for (const extension of ["br", "gz", "zst"]) {
      expect(existsSync(join(publicDir, `app.js.${extension}`))).toBe(false)
      expect(existsSync(join(publicDir, `report.pdf.${extension}`))).toBe(false)
    }

    const server = await startBuiltServer(root, {})
    try {
      for (const encoding of ["identity", "br, gzip"]) {
        const asset = await sendRaw({ port: server.port, path: "/report.pdf", headers: { "accept-encoding": encoding } })
        expect(asset.status).toBe(200)
        expect(asset.headers["content-encoding"]).toBeUndefined()
        expect(asset.body.toString("utf8")).toBe(publicPdf)
      }
      const first = await sendRaw({
        port: server.port,
        path: "/api/data",
        headers: { "accept-encoding": "br, gzip" },
      })
      expect(first.status).toBe(200)
      expect(first.headers["content-encoding"]).toBe("br")
      expect(first.headers.vary).toBe("Accept-Encoding")
      expect(first.headers.etag).toMatch(/^W\/".+"$/)
      expect(headerList(first.headers["set-cookie"])).toContain("sid=1; HttpOnly")
      expect(first.headers["x-content-type-options"]).toBe("nosniff")
      expect(first.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin")
      expect(first.headers["strict-transport-security"]).toBe("max-age=31536000")
      expect(brotliDecompressSync(first.body).toString("utf8")).toBe(payloadJson)

      const etag = String(first.headers.etag)
      const revalidated = await sendRaw({
        port: server.port,
        path: "/api/data",
        headers: { "accept-encoding": "br, gzip", "if-none-match": etag },
      })
      expect(revalidated.status).toBe(304)
      expect(revalidated.body.byteLength).toBe(0)
      expect(revalidated.headers["content-encoding"]).toBeUndefined()
      expect(revalidated.headers.etag).toBe(etag)
      expect(revalidated.headers.vary).toBe("Accept-Encoding")
      expect(headerList(revalidated.headers["set-cookie"])).toContain("sid=1; HttpOnly")
      expect(revalidated.headers["x-content-type-options"]).toBe("nosniff")
      expect(revalidated.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin")
      expect(revalidated.headers["strict-transport-security"]).toBe("max-age=31536000")

      const forwarded = await sendRaw({
        port: server.port,
        path: "/api/forward",
        headers: { "accept-encoding": "br, gzip" },
      })
      expect(forwarded.status).toBe(200)
      const forwardText = forwarded.headers["content-encoding"] === "br"
        ? brotliDecompressSync(forwarded.body).toString("utf8")
        : forwarded.body.toString("utf8")
      expect(JSON.parse(forwardText)).toEqual({
        encoding: null,
        itemCount: payload.items.length,
        first: payload.items[0],
      })
    }
    finally {
      await server.close()
    }
  }, 180_000)

  it("runs compress middleware with Server-Timing and ETag validation in real vite dev", async () => {
    const root = await createProject({
      "package.json": JSON.stringify({ name: "compress-dev", private: true, type: "module" }),
      ...fixtureFiles,
    })
    const server = await createServer({
      cacheDir: `${root}.vite-cache`,
      configFile: false,
      logLevel: "silent",
      plugins: [vitehub({ compress: true }), nitro()],
      root,
      server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
    })
    try {
      await server.listen()
      const address = server.httpServer?.address()
      if (!address || typeof address === "string") throw new Error("Expected a TCP dev server address.")

      const first = await sendRaw({
        port: address.port,
        path: "/api/data",
        headers: { "accept-encoding": "br, gzip" },
      })
      expect(first.status).toBe(200)
      expect(first.headers["content-encoding"]).toBeUndefined()
      expect(first.headers["server-timing"]).toContain("vitehub-compress")
      expect(first.headers["server-timing"]).toContain("identity:dev")
      expect(first.headers.etag).toMatch(/^W\/".+"$/)
      expect(first.body.toString("utf8")).toBe(payloadJson)

      const etag = String(first.headers.etag)
      const revalidated = await sendRaw({
        port: address.port,
        path: "/api/data",
        headers: { "accept-encoding": "br, gzip", "if-none-match": etag },
      })
      expect(revalidated.status).toBe(304)
      expect(revalidated.body.byteLength).toBe(0)
      expect(revalidated.headers.etag).toBe(etag)
      expect(revalidated.headers["server-timing"]).toContain("vitehub-compress")
      expect(revalidated.headers["server-timing"]).toContain("not-modified")
    }
    finally {
      await server.close()
    }
  }, 180_000)

  it("uses web runtime with ETag-only auto mode and zero node:zlib on cloudflare-module", async () => {
    const root = await buildApp("compress-cf-auto", { host: "cloudflare", compress: true })

    const generatedPlugin = await readFile(join(root, ".vitehub/nitro/request-policy.mjs"), "utf8")
    expect(generatedPlugin).toContain("runtime/install")
    expect(generatedPlugin).not.toContain("runtime/install.node")

    const bundle = await readJsBundleSources(join(root, ".output/server"))
    expect(hasNodeZlibImport(bundle)).toBe(false)
    expect(bundle).not.toContain("node:zlib")
    expect(bundle).toContain("CompressionStream")

    const publicDir = join(root, ".output/public")
    expect(existsSync(join(publicDir, "app.js"))).toBe(true)
    expect(existsSync(join(publicDir, "app.js.br"))).toBe(false)
    expect(existsSync(join(publicDir, "app.js.gz"))).toBe(false)
    expect(existsSync(join(publicDir, "app.js.zst"))).toBe(false)

    const { worker } = await startCloudflareWorker(root)
    try {
      const first = await worker.dispatchFetch("http://example.com/api/data", {
        headers: { "accept-encoding": "br, gzip" },
      })
      expect(first.status).toBe(200)
      expect(first.headers.get("content-encoding")).toBeNull()
      expect(first.headers.get("vary")).toBeNull()
      expect(first.headers.get("etag")).toMatch(/^W\/".+"$/)
      expect(await first.text()).toBe(payloadJson)

      const etag = String(first.headers.get("etag"))
      const revalidated = await worker.dispatchFetch("http://example.com/api/data", {
        headers: { "accept-encoding": "br, gzip", "if-none-match": etag },
      })
      expect(revalidated.status).toBe(304)
      expect(await revalidated.text()).toBe("")
      expect(revalidated.headers.get("content-encoding")).toBeNull()
      expect(revalidated.headers.get("etag")).toBe(etag)
    }
    finally {
      await worker.dispose()
    }
  }, 180_000)

  it("compresses gzip once on cloudflare-module under mode: always with zero node:zlib", async () => {
    const root = await buildApp("compress-cf-always", { host: "cloudflare", compress: { mode: "always" } })

    const generatedPlugin = await readFile(join(root, ".vitehub/nitro/request-policy.mjs"), "utf8")
    expect(generatedPlugin).toContain("runtime/install")
    expect(generatedPlugin).not.toContain("runtime/install.node")

    const bundle = await readJsBundleSources(join(root, ".output/server"))
    expect(hasNodeZlibImport(bundle)).toBe(false)
    expect(bundle).not.toContain("node:zlib")
    expect(bundle).toContain("CompressionStream")

    const publicDir = join(root, ".output/public")
    expect(existsSync(join(publicDir, "app.js"))).toBe(true)
    expect(existsSync(join(publicDir, "app.js.br"))).toBe(false)
    expect(existsSync(join(publicDir, "app.js.gz"))).toBe(false)
    expect(existsSync(join(publicDir, "app.js.zst"))).toBe(false)

    const { worker, port } = await startCloudflareWorker(root)
    try {
      const first = await sendRaw({
        port,
        path: "/api/data",
        headers: { "accept-encoding": "gzip" },
      })
      expect(first.status).toBe(200)
      expect(first.headers["content-encoding"]).toBe("gzip")
      expect(first.headers.vary).toBe("Accept-Encoding")
      expect(first.headers.etag).toMatch(/^W\/".+"$/)
      expect(gunzipSync(first.body).toString("utf8")).toBe(payloadJson)
    }
    finally {
      await worker.dispose()
    }
  }, 180_000)

  it("uses web runtime with zero node:zlib and no static precompression on vercel", async () => {
    const root = await buildApp("compress-vercel", { host: "vercel", compress: true })

    const generatedPlugin = await readFile(join(root, ".vitehub/nitro/request-policy.mjs"), "utf8")
    expect(generatedPlugin).toContain("runtime/install")
    expect(generatedPlugin).not.toContain("runtime/install.node")

    const bundle = await readJsBundleSources(join(root, ".vercel/output/functions"))
    expect(hasNodeZlibImport(bundle)).toBe(false)
    expect(bundle).not.toContain("node:zlib")
    expect(bundle).toContain("CompressionStream")

    const staticDir = join(root, ".vercel/output/static")
    expect(existsSync(join(staticDir, "app.js"))).toBe(true)
    expect(existsSync(join(staticDir, "app.js.br"))).toBe(false)
    expect(existsSync(join(staticDir, "app.js.gz"))).toBe(false)
    expect(existsSync(join(staticDir, "app.js.zst"))).toBe(false)
  }, 180_000)
})
