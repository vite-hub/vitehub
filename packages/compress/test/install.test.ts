import * as zlib from "node:zlib"
import { H3 } from "h3"
import { describe, expect, it, vi } from "vitest"

import { installCompress as installPublicWebCompress } from "../src/nitro.ts"
import { installCompress as installPublicNodeCompress } from "../src/nitro.node.ts"
import { resolveCompressPlan, type CompressHost } from "../src/plan.ts"
import { installCompress as installWebCompress } from "../src/runtime/install.ts"
import { installCompress as installNodeCompress } from "../src/runtime/install.node.ts"
import { isExcludedPath, type CompressInstallOptions, type NitroAppLike } from "../src/runtime/shared.ts"

const payload = {
  message: "vitehub runtime compression fixture payload ".repeat(60),
  items: Array.from({ length: 20 }, (_, index) => ({ id: index, label: `item-${index}` })),
}
const payloadJson = JSON.stringify(payload)
const htmlText = `<p>${"vitehub compress html body ".repeat(80)}</p>`

function externalRequest(
  url: string,
  init?: RequestInit,
  runtime: Record<string, unknown> = { name: "node" },
): Request {
  return Object.assign(new Request(url, init), { runtime })
}

function decodeBody(bytes: Uint8Array, encoding: string | null): string {
  const plain = encoding === "zstd"
    ? zlib.zstdDecompressSync(bytes)
    : encoding === "br"
      ? zlib.brotliDecompressSync(bytes)
      : encoding === "gzip"
        ? zlib.gunzipSync(bytes)
        : bytes
  return new TextDecoder().decode(plain)
}

function addSecurityHeadersInPlace(response: Response, headers: ReadonlyArray<readonly [string, string]>): Response {
  if (response.status === 101) return response
  for (const [name, value] of headers) {
    if (!response.headers.has(name)) response.headers.set(name, value)
  }
  return response
}

function toInstallOptions(
  plan: NonNullable<ReturnType<typeof resolveCompressPlan>>,
): CompressInstallOptions {
  return {
    compressor: plan.compressor,
    dev: plan.dev,
    encodings: plan.encodings,
    etag: plan.etag,
    exclude: plan.exclude,
    threshold: plan.threshold,
  }
}

function createH3Fixture(options: CompressInstallOptions) {
  const h3 = new H3()
  h3.get("/api/data", (event) => {
    event.res.headers.append("set-cookie", "session=abc123; Path=/; HttpOnly")
    event.res.headers.append("set-cookie", "theme=dark; Path=/")
    event.res.headers.set("access-control-allow-origin", "https://app.example")
    event.res.headers.set("access-control-allow-credentials", "true")
    event.res.headers.set("content-language", "en")
    event.res.headers.set("x-custom-app", "ok")
    return payload
  })
  h3.get("/api/tagged", () =>
    new Response(payloadJson, {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "etag": '"upstream-tag"',
      },
    }))
  h3.get("/api/stream", () => new Response(htmlText, { headers: { "content-type": "text/html" } }))
  h3.get("/api/stream/events", () => new Response(htmlText, { headers: { "content-type": "text/html" } }))
  h3.get("/api/streaming", () => new Response(htmlText, { headers: { "content-type": "text/html" } }))
  h3.get("/api/error", () =>
    new Response(`<html><body>${"error details ".repeat(120)}<script>window.__nitro_dev__=1</script></body></html>`, {
      status: 500,
      headers: { "content-type": "text/html; charset=utf-8" },
    }))
  h3.get("/api/missing", () =>
    new Response(JSON.stringify({ error: "not found", detail: "x".repeat(1500) }), {
      status: 404,
      headers: { "content-type": "application/json" },
    }))

  const nitroApp: NitroAppLike & { fetch: (request: Request, ...rest: unknown[]) => Promise<Response> } = {
    fetch: (request: Request) => Promise.resolve(h3.fetch(request)),
  }
  installNodeCompress(nitroApp, options)

  const compressedFetch = nitroApp.fetch
  const securityHeaders: ReadonlyArray<readonly [string, string]> = [
    ["Strict-Transport-Security", "max-age=31536000"],
    ["X-Content-Type-Options", "nosniff"],
    ["Referrer-Policy", "strict-origin-when-cross-origin"],
  ]
  nitroApp.fetch = async (request: Request, ...rest: unknown[]) =>
    addSecurityHeadersInPlace(await compressedFetch.call(nitroApp, request, ...rest), securityHeaders)

  return nitroApp
}

describe("runtime install (H3 fixture)", () => {
  const prodNodePlan = resolveCompressPlan({ mode: "auto" }, "node", { dev: false })
  if (!prodNodePlan) throw new Error("expected node plan")

  it.each(["zstd", "br", "gzip"] as const)(
    "compresses external requests with %s, sets weak ETag, and preserves cookies/CORS/security headers",
    async (encoding) => {
      const app = createH3Fixture(toInstallOptions(prodNodePlan))
      const response = await app.fetch(
        externalRequest("http://localhost/api/data", { headers: { "accept-encoding": encoding } }),
      )

      expect(response.status).toBe(200)
      expect(response.headers.get("content-encoding")).toBe(encoding)
      expect(response.headers.get("vary")).toContain("Accept-Encoding")
      expect(response.headers.get("etag")).toMatch(/^W\/"[0-9a-f]+-[\w-]+"$/)
      expect(response.headers.get("server-timing")).toBeNull()
      expect(response.headers.getSetCookie()).toEqual([
        "session=abc123; Path=/; HttpOnly",
        "theme=dark; Path=/",
      ])
      expect(response.headers.get("access-control-allow-origin")).toBe("https://app.example")
      expect(response.headers.get("access-control-allow-credentials")).toBe("true")
      expect(response.headers.get("x-content-type-options")).toBe("nosniff")
      expect(response.headers.get("strict-transport-security")).toBe("max-age=31536000")

      const raw = new Uint8Array(await response.arrayBuffer())
      expect(raw.byteLength).toBeLessThan(payloadJson.length)
      expect(decodeBody(raw, encoding)).toBe(payloadJson)
    },
  )

  it("answers matching If-None-Match with 304, preserves Set-Cookie/CORS/security headers, and drops representation headers", async () => {
    const app = createH3Fixture(toInstallOptions(prodNodePlan))
    const first = await app.fetch(
      externalRequest("http://localhost/api/data", { headers: { "accept-encoding": "br" } }),
    )
    const etag = first.headers.get("etag")
    expect(etag).toBeTruthy()
    await first.arrayBuffer()

    const revalidated = await app.fetch(
      externalRequest("http://localhost/api/data", {
        headers: {
          "accept-encoding": "br",
          "if-none-match": etag ?? "",
        },
      }),
    )

    expect(revalidated.status).toBe(304)
    expect((await revalidated.arrayBuffer()).byteLength).toBe(0)
    expect(revalidated.headers.get("etag")).toBe(etag)
    expect(revalidated.headers.get("vary")).toContain("Accept-Encoding")
    expect(revalidated.headers.getSetCookie()).toEqual([
      "session=abc123; Path=/; HttpOnly",
      "theme=dark; Path=/",
    ])
    expect(revalidated.headers.get("access-control-allow-origin")).toBe("https://app.example")
    expect(revalidated.headers.get("access-control-allow-credentials")).toBe("true")
    expect(revalidated.headers.get("x-content-type-options")).toBe("nosniff")
    expect(revalidated.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin")
    expect(revalidated.headers.get("x-custom-app")).toBe("ok")
    expect(revalidated.headers.get("content-type")).toBeNull()
    expect(revalidated.headers.get("content-length")).toBeNull()
    expect(revalidated.headers.get("content-encoding")).toBeNull()
    expect(revalidated.headers.get("content-language")).toBeNull()
    expect(revalidated.headers.get("server-timing")).toBeNull()
  })

  it("skips coding, ETag generation, and 304 on internal sub-requests without request.runtime", async () => {
    const app = createH3Fixture(toInstallOptions(prodNodePlan))

    const plainInternal = new Request("http://localhost/api/data", {
      headers: { "accept-encoding": "zstd, br, gzip" },
    })
    const res1 = await app.fetch(plainInternal)
    expect(res1.status).toBe(200)
    expect(res1.headers.get("content-encoding")).toBeNull()
    expect(res1.headers.get("vary")).toBeNull()
    expect(res1.headers.get("etag")).toBeNull()
    expect(await res1.text()).toBe(payloadJson)

    const undefinedRuntime = Object.assign(
      new Request("http://localhost/api/tagged", {
        headers: {
          "accept-encoding": "gzip",
          "if-none-match": '"upstream-tag"',
        },
      }),
      { runtime: undefined },
    )
    const res2 = await app.fetch(undefinedRuntime)
    expect(res2.status).toBe(200)
    expect(res2.headers.get("content-encoding")).toBeNull()
    expect(await res2.text()).toBe(payloadJson)
  })

  it("preserves this receiver and extra arguments passed to nitroApp.fetch", async () => {
    const spy = vi.fn(function (this: unknown, _req: Request, extra: unknown) {
      return new Response(JSON.stringify({ sameThis: this === nitroApp, extra }), {
        headers: { "content-type": "application/json" },
      })
    })
    const nitroApp: NitroAppLike & { fetch: (req: Request, extra?: unknown) => Promise<Response> } = {
      fetch: spy as unknown as (req: Request, extra?: unknown) => Promise<Response>,
    }
    installNodeCompress(nitroApp, toInstallOptions(prodNodePlan))

    const internalRes = await nitroApp.fetch(new Request("http://localhost/x"), "ctx-1")
    expect(await internalRes.json()).toEqual({ sameThis: true, extra: "ctx-1" })

    const externalRes = await nitroApp.fetch(externalRequest("http://localhost/x"), "ctx-2")
    expect(await externalRes.json()).toEqual({ sameThis: true, extra: "ctx-2" })
    expect(spy).toHaveBeenCalledTimes(2)
  })
})

describe("guards and policy semantics", () => {
  it("skips excluded exact paths and subpaths while compressing non-matching siblings", async () => {
    const plan = resolveCompressPlan({ mode: "auto", exclude: ["/api/stream"] }, "node", { dev: false })
    if (!plan) throw new Error("expected plan")
    const app = createH3Fixture(toInstallOptions(plan))

    for (const url of [
      "http://localhost/api/stream",
      "http://localhost/api/stream/events",
      "http://localhost/api/stream/events?token=1",
    ]) {
      const res = await app.fetch(externalRequest(url, { headers: { "accept-encoding": "gzip" } }))
      expect(res.headers.get("content-encoding"), url).toBeNull()
      expect(res.headers.get("etag"), url).toBeNull()
      expect(await res.text()).toBe(htmlText)
    }

    const sibling = await app.fetch(
      externalRequest("http://localhost/api/streaming", { headers: { "accept-encoding": "gzip" } }),
    )
    expect(sibling.headers.get("content-encoding")).toBe("gzip")
    expect(sibling.headers.get("etag")).toMatch(/^W\/"/)
    expect(decodeBody(new Uint8Array(await sibling.arrayBuffer()), "gzip")).toBe(htmlText)
    expect(isExcludedPath("/api/stream/", ["/api/stream"])).toBe(true)
    expect(isExcludedPath("/api/streaming", ["/api/stream/"])).toBe(false)
  })

  it("leaves 1xx, 204, 205, 206, 304, Content-Range, Content-Encoding, and text/event-stream untouched", async () => {
    const plan = resolveCompressPlan({ mode: "auto" }, "node", { dev: false })
    if (!plan) throw new Error("expected plan")

    const upgrade = { status: 101, statusText: "Switching Protocols", headers: new Headers(), body: null } as unknown as Response
    const cases: Response[] = [
      upgrade,
      new Response(null, { status: 204, headers: { "content-type": "text/html" } }),
      new Response(null, { status: 205, headers: { "content-type": "text/html" } }),
      new Response(htmlText, { status: 206, headers: { "content-type": "text/html", "content-range": "bytes 0-9/100" } }),
      new Response(null, { status: 304, headers: { "content-type": "text/html" } }),
      new Response(htmlText, { headers: { "content-type": "text/html", "content-range": "bytes */100" } }),
      new Response(htmlText, { headers: { "content-type": "text/html", "content-encoding": "gzip" } }),
      new Response(`data: ${"event ".repeat(300)}\n\n`, { headers: { "content-type": "text/event-stream" } }),
    ]

    for (const upstream of cases) {
      const nitroApp: NitroAppLike & { fetch: (req: Request) => Promise<Response> } = {
        fetch: async () => upstream,
      }
      installNodeCompress(nitroApp, toInstallOptions(plan))
      const out = await nitroApp.fetch(
        externalRequest("http://localhost/raw", { headers: { "accept-encoding": "zstd, br, gzip" } }),
      )
      expect(out).toBe(upstream)
    }
  })

  it("is a no-op when etag is false and encodings is empty", () => {
    const originalFetch = vi.fn(async () => new Response(htmlText, { headers: { "content-type": "text/html" } }))
    const nitroApp: NitroAppLike = { fetch: originalFetch }
    installNodeCompress(nitroApp, {
      compressor: "off",
      dev: false,
      encodings: [],
      etag: false,
      exclude: [],
      threshold: 1024,
    })
    expect(nitroApp.fetch).toBe(originalFetch)
  })

  it("skips coding and emits Server-Timing desc=\"identity:dev\" for dev auto on every host", async () => {
    const hosts: readonly CompressHost[] = ["node", "cloudflare", "vercel", "netlify", "deno"]
    for (const host of hosts) {
      const plan = resolveCompressPlan({ mode: "auto" }, host, { dev: true })
      if (!plan) throw new Error(`expected dev auto plan for ${host}`)
      const app = createH3Fixture(toInstallOptions(plan))

      const res = await app.fetch(
        externalRequest("http://localhost/api/data", { headers: { "accept-encoding": "zstd, br, gzip" } }),
      )
      expect(res.status, host).toBe(200)
      expect(res.headers.get("content-encoding"), host).toBeNull()
      expect(res.headers.get("vary"), host).toBeNull()
      expect(res.headers.get("etag"), host).toMatch(/^W\/"/)
      expect(res.headers.get("server-timing"), host).toMatch(
        /^vitehub-compress;dur=\d+\.\d;desc="identity:dev"$/,
      )
      expect(await res.text(), host).toBe(payloadJson)

      const tag = res.headers.get("etag") ?? ""
      const revalidated = await app.fetch(
        externalRequest("http://localhost/api/data", {
          headers: { "accept-encoding": "gzip", "if-none-match": tag },
        }),
      )
      expect(revalidated.status, host).toBe(304)
      expect(revalidated.headers.get("server-timing"), host).toMatch(
        /^vitehub-compress;dur=\d+\.\d;desc="not-modified"$/,
      )
    }
  })

  it("never emits identity:host in dev mode even if compressor is host, and appends to existing or immutable Server-Timing", async () => {
    const nitroApp: NitroAppLike & { fetch: (req: Request) => Promise<Response> } = {
      fetch: async (req: Request) => {
        if (new URL(req.url).pathname === "/immutable") {
          return Response.redirect("http://localhost/next", 302)
        }
        return new Response(htmlText, {
          headers: {
            "content-type": "text/html",
            "server-timing": 'db;dur=4.2;desc="query"',
          },
        })
      },
    }
    installNodeCompress(nitroApp, {
      compressor: "host",
      dev: true,
      encodings: [],
      etag: true,
      exclude: [],
      threshold: 1024,
    })

    const res = await nitroApp.fetch(
      externalRequest("http://localhost/page", { headers: { "accept-encoding": "gzip" } }),
    )
    expect(res.headers.get("content-encoding")).toBeNull()
    expect(res.headers.get("server-timing")).toMatch(
      /^db;dur=4\.2;desc="query", vitehub-compress;dur=\d+\.\d;desc="identity:dev"$/,
    )

    const redirected = await nitroApp.fetch(
      externalRequest("http://localhost/immutable", { headers: { "accept-encoding": "gzip" } }),
    )
    expect(redirected.status).toBe(302)
    expect(redirected.headers.get("server-timing")).toMatch(
      /^vitehub-compress;dur=\d+\.\d;desc="identity:type"$/,
    )
  })

  it("compresses < 400 responses and skips >= 400 responses in dev always while emitting Server-Timing", async () => {
    const plan = resolveCompressPlan({ mode: "always" }, "node", { dev: true })
    if (!plan) throw new Error("expected dev always plan")
    const app = createH3Fixture(toInstallOptions(plan))

    const ok = await app.fetch(
      externalRequest("http://localhost/api/data", { headers: { "accept-encoding": "br, gzip" } }),
    )
    expect(ok.status).toBe(200)
    expect(ok.headers.get("content-encoding")).toBe("br")
    expect(ok.headers.get("server-timing")).toMatch(/^vitehub-compress;dur=\d+\.\d;desc="br"$/)
    expect(decodeBody(new Uint8Array(await ok.arrayBuffer()), "br")).toBe(payloadJson)

    const error500 = await app.fetch(
      externalRequest("http://localhost/api/error", { headers: { "accept-encoding": "zstd, br, gzip" } }),
    )
    expect(error500.status).toBe(500)
    expect(error500.headers.get("content-encoding")).toBeNull()
    expect(error500.headers.get("server-timing")).toMatch(/^vitehub-compress;dur=\d+\.\d;desc="identity:dev"$/)
    expect(await error500.text()).toContain("window.__nitro_dev__=1")

    const error404 = await app.fetch(
      externalRequest("http://localhost/api/missing", { headers: { "accept-encoding": "gzip" } }),
    )
    expect(error404.status).toBe(404)
    expect(error404.headers.get("content-encoding")).toBeNull()
    expect(error404.headers.get("server-timing")).toMatch(/^vitehub-compress;dur=\d+\.\d;desc="identity:dev"$/)
  })

  it("never emits Server-Timing in production across server and host policies", async () => {
    const hostPlan = resolveCompressPlan({ mode: "auto" }, "cloudflare", { dev: false })
    if (!hostPlan) throw new Error("expected cloudflare plan")
    const app = createH3Fixture({ ...toInstallOptions(hostPlan), dev: undefined })

    const res = await app.fetch(
      externalRequest("http://localhost/api/data", { headers: { "accept-encoding": "gzip" } }),
    )
    expect(res.headers.get("content-encoding")).toBeNull()
    expect(res.headers.get("vary")).toBeNull()
    expect(res.headers.get("etag")).toMatch(/^W\/"/)
    expect(res.headers.get("server-timing")).toBeNull()

    const revalidated = await app.fetch(
      externalRequest("http://localhost/api/data", {
        headers: { "accept-encoding": "gzip", "if-none-match": res.headers.get("etag") ?? "" },
      }),
    )
    expect(revalidated.status).toBe(304)
    expect(revalidated.headers.get("server-timing")).toBeNull()
  })

  it("supports Web runtime installer with CompressionStream and serves live streams as identity", async () => {
    const encoder = new TextEncoder()
    const nitroApp: NitroAppLike & { fetch: (req: Request) => Promise<Response> } = {
      fetch: async (req: Request) => {
        if (new URL(req.url).pathname === "/live") {
          const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
            start(controller) {
              setTimeout(() => {
                controller.enqueue(encoder.encode("live-first "))
                setTimeout(() => {
                  controller.enqueue(encoder.encode("live-second"))
                  controller.close()
                }, 15)
              }, 15)
            },
          })
          return new Response(stream, { headers: { "content-type": "text/plain" } })
        }
        return new Response(payloadJson, { headers: { "content-type": "application/json" } })
      },
    }

    installWebCompress(nitroApp, {
      compressor: "server",
      dev: false,
      encodings: ["br", "gzip"],
      etag: true,
      exclude: [],
      threshold: 1024,
    })

    const compressed = await nitroApp.fetch(
      externalRequest("http://localhost/json", { headers: { "accept-encoding": "gzip" } }, { name: "cloudflare" }),
    )
    expect(compressed.headers.get("content-encoding")).toBe("gzip")
    expect(compressed.headers.get("etag")).toMatch(/^W\/"/)
    expect(compressed.headers.get("server-timing")).toBeNull()
    expect(decodeBody(new Uint8Array(await compressed.arrayBuffer()), "gzip")).toBe(payloadJson)

    const live = await nitroApp.fetch(
      externalRequest("http://localhost/live", { headers: { "accept-encoding": "gzip" } }, { name: "cloudflare" }),
    )
    expect(live.headers.get("content-encoding")).toBeNull()
    expect(await live.text()).toBe("live-first live-second")
  })
})

describe("public @vite-hub/compress/nitro installer", () => {
  it("applies production defaults when options are omitted on Node and Web entries", async () => {
    for (const [label, install] of [
      ["node", installPublicNodeCompress],
      ["web", installPublicWebCompress],
    ] as const) {
      const nitroApp: NitroAppLike & { fetch: (req: Request) => Promise<Response> } = {
        fetch: async (req: Request) => {
          if (new URL(req.url).pathname === "/logo.png") {
            return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), {
              headers: { "content-type": "image/png" },
            })
          }
          return new Response(payloadJson, { headers: { "content-type": "application/json" } })
        },
      }
      install(nitroApp)

      const res = await nitroApp.fetch(
        externalRequest("http://localhost/api/data", { headers: { "accept-encoding": "gzip" } }),
      )
      expect(res.status, label).toBe(200)
      expect(res.headers.get("content-encoding"), label).toBe("gzip")
      expect(res.headers.get("vary"), label).toContain("Accept-Encoding")
      expect(res.headers.get("server-timing"), label).toBeNull()
      const tag = res.headers.get("etag") ?? ""
      expect(tag, label).toMatch(/^W\/"/)
      expect(decodeBody(new Uint8Array(await res.arrayBuffer()), "gzip"), label).toBe(payloadJson)

      const revalidated = await nitroApp.fetch(
        externalRequest("http://localhost/api/data", {
          headers: { "accept-encoding": "gzip", "if-none-match": tag },
        }),
      )
      expect(revalidated.status, label).toBe(304)

      const png = await nitroApp.fetch(
        externalRequest("http://localhost/logo.png", { headers: { "accept-encoding": "gzip" } }),
      )
      expect(png.status, label).toBe(200)
      expect(png.headers.get("content-encoding"), label).toBeNull()
      expect(png.headers.get("vary"), label).toBeNull()
      expect(png.headers.get("etag"), label).toMatch(/^W\/"/)
    }
  })

  it("defaults compressor to off when dev is true and honors partial overrides", async () => {
    const devApp: NitroAppLike & { fetch: (req: Request) => Promise<Response> } = {
      fetch: async () => new Response(payloadJson, { headers: { "content-type": "application/json" } }),
    }
    installPublicNodeCompress(devApp, { dev: true })

    const devRes = await devApp.fetch(
      externalRequest("http://localhost/api/data", { headers: { "accept-encoding": "zstd, br, gzip" } }),
    )
    expect(devRes.status).toBe(200)
    expect(devRes.headers.get("content-encoding")).toBeNull()
    expect(devRes.headers.get("etag")).toMatch(/^W\/"/)
    expect(devRes.headers.get("server-timing")).toMatch(/^vitehub-compress;dur=\d+\.\d;desc="identity:dev"$/)

    const excludedApp: NitroAppLike & { fetch: (req: Request) => Promise<Response> } = {
      fetch: async () => new Response("tiny", { headers: { "content-type": "text/plain" } }),
    }
    installPublicNodeCompress(excludedApp, {
      encodings: ["gzip"],
      exclude: ["/skip"],
      threshold: 0,
    })

    const skipped = await excludedApp.fetch(
      externalRequest("http://localhost/skip/item", { headers: { "accept-encoding": "gzip" } }),
    )
    expect(skipped.headers.get("content-encoding")).toBeNull()
    expect(skipped.headers.get("etag")).toBeNull()

    const smallEncoded = await excludedApp.fetch(
      externalRequest("http://localhost/ok", { headers: { "accept-encoding": "gzip, identity;q=0" } }),
    )
    expect(smallEncoded.headers.get("content-encoding")).toBe("gzip")

    const originalFetch = vi.fn(async () => new Response(payloadJson, { headers: { "content-type": "application/json" } }))
    const noopApp: NitroAppLike = { fetch: originalFetch }
    installPublicNodeCompress(noopApp, { compressor: "off", etag: false })
    expect(noopApp.fetch).toBe(originalFetch)
  })

  it("wraps nitroApp.h3.fetch when present so captured nitroApp.fetch wrappers stay active after async plugin init", async () => {
    const h3 = {
      fetch: async (_request: Request) => new Response(payloadJson, { headers: { "content-type": "application/json" } }),
    }
    const nitroApp: NitroAppLike = {
      h3,
      fetch: (request: Request) => h3.fetch(request),
    }
    const capturedFetch = nitroApp.fetch as (request: Request) => Promise<Response>

    installPublicNodeCompress(nitroApp)

    const response = await capturedFetch(
      externalRequest("http://localhost/late", { headers: { "accept-encoding": "gzip" } }),
    )
    expect(response.headers.get("content-encoding")).toBe("gzip")
    expect(response.headers.get("etag")).toMatch(/^W\/"/)
  })
})
