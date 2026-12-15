import { request as httpRequest } from "node:http"
import { builtinModules } from "node:module"
import { fileURLToPath } from "node:url"
import * as zlib from "node:zlib"
import { build } from "esbuild"
import { Miniflare } from "miniflare"
import { describe, expect, it } from "vitest"

const installEntry = fileURLToPath(new URL("../src/runtime/install.ts", import.meta.url))
const urlEntry = fileURLToPath(new URL("../src/url.ts", import.meta.url))
const payload = {
  service: "vitehub-compress-miniflare",
  content: "cloudflare workers manual body encoding verification ".repeat(60),
}
const payloadJson = JSON.stringify(payload)

interface RawHttpResponse {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: Buffer
}

function rawHttpGet(url: URL, headers: Record<string, string>): Promise<RawHttpResponse> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: "GET", headers }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk: Buffer) => chunks.push(chunk))
      res.on("end", () => {
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks),
        })
      })
      res.on("error", reject)
    })
    req.on("error", reject)
    req.end()
  })
}

async function bundleWorkerScript(): Promise<string> {
  const source = `
import { installCompress } from ${JSON.stringify(installEntry)}
import { decodeUrlState, encodeUrlState } from ${JSON.stringify(urlEntry)}

const payloadJson = ${JSON.stringify(payloadJson)}
const encoder = new TextEncoder()

const nitroApp = {
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/url-state") {
      const sample = { tab: "filters", tags: ["workerd", "deflate-raw", "zero-deps"], page: 3 }
      const encoded = encodeUrlState(sample)
      const decoded = decodeUrlState(encoded)
      const capped = decodeUrlState(encoded, { maxBytes: 8 })
      return new Response(JSON.stringify({ encoded, decoded, capped: capped === undefined }), {
        headers: { "content-type": "application/json" },
      })
    }
    if (url.pathname === "/probe-codecs") {
      const supported = {}
      for (const format of ["zstd", "brotli", "gzip"]) {
        try {
          new CompressionStream(format)
          supported[format] = true
        }
        catch {
          supported[format] = false
        }
      }
      return new Response(JSON.stringify(supported), {
        headers: { "content-type": "application/json" },
      })
    }
    if (url.pathname === "/stream") {
      let timer
      const stream = new ReadableStream({
        start(controller) {
          timer = setTimeout(() => {
            controller.enqueue(encoder.encode("chunk-1\\n"))
            timer = setTimeout(() => {
              controller.enqueue(encoder.encode("chunk-2\\n"))
              controller.close()
            }, 120)
          }, 20)
        },
        cancel() {
          clearTimeout(timer)
        },
      })
      return new Response(stream, {
        headers: { "content-type": "text/plain; charset=utf-8" },
      })
    }
    return new Response(payloadJson, {
      headers: { "content-type": "application/json; charset=utf-8" },
    })
  },
}

installCompress(nitroApp, {
  compressor: "server",
  dev: false,
  encodings: ["gzip"],
  etag: true,
  exclude: [],
  threshold: 1024,
})

const compressedFetch = nitroApp.fetch
const securityHeaders = [
  ["Strict-Transport-Security", "max-age=31536000"],
  ["X-Content-Type-Options", "nosniff"],
  ["Referrer-Policy", "strict-origin-when-cross-origin"],
]

nitroApp.fetch = async (request, ...rest) => {
  const response = await compressedFetch.call(nitroApp, request, ...rest)
  if (response.status === 101) return response
  response.headers.set("x-worker-encoding", response.headers.get("content-encoding") ?? "identity")
  for (const [name, value] of securityHeaders) {
    if (!response.headers.has(name)) response.headers.set(name, value)
  }
  return response
}

export default {
  async fetch(request, env, ctx) {
    const override = request.headers.get("x-test-client-accept-encoding")
    const wrapped = Object.assign(new Request(request), {
      runtime: { name: "cloudflare", cloudflare: { env, ctx } },
    })
    if (override !== null) {
      Object.defineProperty(wrapped, "cf", {
        configurable: true,
        enumerable: true,
        value: { ...(request.cf ?? {}), clientAcceptEncoding: override },
      })
    }
    return nitroApp.fetch(wrapped)
  },
}
`
  const result = await build({
    stdin: {
      contents: source,
      resolveDir: fileURLToPath(new URL(".", import.meta.url)),
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
    conditions: ["workerd", "worker", "browser"],
    external: ["node:*", ...builtinModules],
  })
  return result.outputFiles[0]!.text
}

describe("cloudflare workerd / Miniflare", () => {
  it("bundles runtime/install.ts with zero Node.js builtin imports", async () => {
    const result = await build({
      entryPoints: [installEntry],
      bundle: true,
      write: false,
      metafile: true,
      format: "esm",
      platform: "neutral",
      conditions: ["workerd", "worker", "browser"],
      external: ["node:*", ...builtinModules],
    })

    const code = result.outputFiles[0]!.text
    const builtinSet = new Set(builtinModules)
    const externalImports = Object.values(result.metafile.outputs).flatMap(output =>
      output.imports.filter(imp => imp.external).map(imp => imp.path),
    )

    expect(externalImports.filter(spec => spec.startsWith("node:") || builtinSet.has(spec))).toEqual([])
    expect(code).not.toMatch(/["']node:/)
  })

  it("bundles url.ts with zero Node.js builtin imports", async () => {
    const result = await build({
      entryPoints: [urlEntry],
      bundle: true,
      write: false,
      metafile: true,
      format: "esm",
      platform: "neutral",
      conditions: ["workerd", "worker", "browser"],
      external: ["node:*", ...builtinModules],
    })

    const code = result.outputFiles[0]!.text
    const builtinSet = new Set(builtinModules)
    const externalImports = Object.values(result.metafile.outputs).flatMap(output =>
      output.imports.filter(imp => imp.external).map(imp => imp.path),
    )

    expect(externalImports.filter(spec => spec.startsWith("node:") || builtinSet.has(spec))).toEqual([])
    expect(code).not.toMatch(/(?:from|import|require)\s*\(?["']node:/)
  })

  it("preserves encodeBody: manual across in-place security headers, probes brotli, and streams live bodies as identity", { timeout: 30_000 }, async () => {
    const script = await bundleWorkerScript()
    const worker = new Miniflare({
      compatibilityDate: "2026-07-14",
      cf: false,
      modules: true,
      script,
    })

    try {
      const baseUrl = await worker.ready

      const probeRes = await fetch(new URL("/probe-codecs", baseUrl))
      const supported = await probeRes.json() as { zstd: boolean, brotli: boolean, gzip: boolean }
      expect(supported.gzip).toBe(true)

      const urlStateRes = await fetch(new URL("/url-state", baseUrl))
      const urlStateBody = await urlStateRes.json() as {
        encoded: string
        decoded: { tab: string, tags: string[], page: number }
        capped: boolean
      }
      expect(urlStateBody.encoded).toMatch(/^1[A-Za-z0-9_-]+$/)
      expect(urlStateBody.decoded).toEqual({ tab: "filters", tags: ["workerd", "deflate-raw", "zero-deps"], page: 3 })
      expect(urlStateBody.capped).toBe(true)

      const gzipWire = await rawHttpGet(new URL("/json", baseUrl), { "accept-encoding": "gzip" })
      expect(gzipWire.status).toBe(200)
      expect(gzipWire.headers["x-worker-encoding"]).toBe("gzip")
      expect(gzipWire.headers["content-encoding"]).toBe("gzip")
      expect(gzipWire.headers["x-content-type-options"]).toBe("nosniff")
      expect(gzipWire.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin")
      expect(gzipWire.headers["strict-transport-security"]).toBe("max-age=31536000")
      expect(gzipWire.headers["server-timing"]).toBeUndefined()
      expect(gzipWire.headers["etag"]).toMatch(/^W\/"/)
      expect(zlib.gunzipSync(gzipWire.body).toString("utf8")).toBe(payloadJson)

      const fetchRes = await fetch(new URL("/json", baseUrl), { headers: { "accept-encoding": "gzip" } })
      expect(fetchRes.status).toBe(200)
      expect(fetchRes.headers.get("x-content-type-options")).toBe("nosniff")
      expect(await fetchRes.json()).toEqual(payload)

      const brGzipWire = await rawHttpGet(new URL("/json", baseUrl), { "accept-encoding": "br, gzip" })
      expect(brGzipWire.status).toBe(200)
      expect(brGzipWire.headers["x-content-type-options"]).toBe("nosniff")
      expect(brGzipWire.headers["x-worker-encoding"]).toBe("gzip")
      const brGzipDecoded = brGzipWire.headers["content-encoding"] === "br"
        ? zlib.brotliDecompressSync(brGzipWire.body).toString("utf8")
        : brGzipWire.headers["content-encoding"] === "gzip"
          ? zlib.gunzipSync(brGzipWire.body).toString("utf8")
          : brGzipWire.body.toString("utf8")
      expect(brGzipDecoded).toBe(payloadJson)

      const cfClientRejectWire = await rawHttpGet(new URL("/json", baseUrl), {
        "accept-encoding": "br, gzip",
        "x-test-client-accept-encoding": "br;q=1, gzip;q=0, identity;q=0",
      })
      expect(cfClientRejectWire.status).toBe(406)
      expect(cfClientRejectWire.headers["vary"]).toBe("Accept-Encoding")
      expect(cfClientRejectWire.headers["x-content-type-options"]).toBe("nosniff")

      const cfClientIdentityWire = await rawHttpGet(new URL("/json", baseUrl), {
        "accept-encoding": "br, gzip",
        "x-test-client-accept-encoding": "gzip;q=0.1, identity;q=1",
      })
      expect(cfClientIdentityWire.status).toBe(200)
      expect(cfClientIdentityWire.headers["x-worker-encoding"]).toBe("identity")
      expect(cfClientIdentityWire.headers["x-content-type-options"]).toBe("nosniff")
      const cfClientIdentityDecoded = cfClientIdentityWire.headers["content-encoding"] === "br"
        ? zlib.brotliDecompressSync(cfClientIdentityWire.body).toString("utf8")
        : cfClientIdentityWire.headers["content-encoding"] === "gzip"
          ? zlib.gunzipSync(cfClientIdentityWire.body).toString("utf8")
          : cfClientIdentityWire.body.toString("utf8")
      expect(cfClientIdentityDecoded).toBe(payloadJson)

      const refusedStream = await rawHttpGet(new URL("/stream", baseUrl), {
        "x-test-client-accept-encoding": "gzip, identity;q=0",
      })
      expect(refusedStream.status).toBe(406)
      expect(refusedStream.headers.vary).toBe("Accept-Encoding")
      expect(refusedStream.body).toHaveLength(0)

      const streamResult = await new Promise<{
        workerEncoding: string | string[] | undefined
        contentEncoding: string | string[] | undefined
        securityHeader: string | string[] | undefined
        chunks: Array<{ bytes: Buffer, at: number }>
      }>((resolve, reject) => {
        const req = httpRequest(new URL("/stream", baseUrl), { headers: { "accept-encoding": "gzip" } }, (res) => {
          const chunks: Array<{ bytes: Buffer, at: number }> = []
          res.on("data", (chunk: Buffer) => {
            chunks.push({ bytes: chunk, at: performance.now() })
          })
          res.on("end", () => {
            resolve({
              workerEncoding: res.headers["x-worker-encoding"],
              contentEncoding: res.headers["content-encoding"],
              securityHeader: res.headers["x-content-type-options"],
              chunks,
            })
          })
          res.on("error", reject)
        })
        req.on("error", reject)
        req.end()
      })

      expect(streamResult.workerEncoding).toBe("identity")
      expect(streamResult.securityHeader).toBe("nosniff")
      const fullStream = Buffer.concat(streamResult.chunks.map(chunk => chunk.bytes))
      const decodedStream = streamResult.contentEncoding === "gzip"
        ? zlib.gunzipSync(fullStream).toString("utf8")
        : fullStream.toString("utf8")
      expect(decodedStream).toBe("chunk-1\nchunk-2\n")
      expect(streamResult.chunks.length).toBeGreaterThanOrEqual(2)
      expect(streamResult.chunks[streamResult.chunks.length - 1]!.at - streamResult.chunks[0]!.at).toBeGreaterThanOrEqual(60)
    }
    finally {
      await worker.dispose()
    }
  })
})
