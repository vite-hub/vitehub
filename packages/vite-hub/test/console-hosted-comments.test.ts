import { createCompressor } from "@vite-hub/compress"
import { H3 } from "h3"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { hostedCommentsLoader } from "@vite-hub/internal/runtime/page-tools-shared"

import viteHubConsoleHostedComments from "../src/console/runtime/hosted-comments-loader.ts"
import { hostedCommentsKeys, withHostedComments } from "../src/console/runtime/server/hosted-comments.ts"
import { consoleTestKey } from "./support/console-signature.ts"

const app = "https://cocina.example.com"
const key = await consoleTestKey("CONSOLE_0A1B2C3D")
const page = "<!doctype html><html><head></head><body><main>Alioli</main></body></html>"

function html(body = page, headers: Record<string, string> = {}): Response {
  return new Response(body, { headers: { "content-type": "text/html; charset=utf-8", ...headers } })
}

async function served(path: string, response: Response = html(), init: RequestInit = {}): Promise<string> {
  return await (await withHostedComments(new Request(`${app}${path}`, init), response)).text()
}

beforeEach(() => {
  for (const [name, value] of Object.entries(key.env)) vi.stubEnv(name, value)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe("the Hosted Comments pill of an app without Comments", () => {
  it("adds the loader with the Console keys of the app to its pages", async () => {
    const body = await served("/recetas/alioli-de-ajo-negro?vitehub")
    expect(body).toBe(page.replace("</body>", `${hostedCommentsLoader("https://console.vitehub.dev", [key.publicKey])}</body>`))
    expect(body).toContain("\"https://console.vitehub.dev/hosted-comments.js\"")
    expect(body).toContain(JSON.stringify(key.publicKey))
    vi.stubGlobal("__VITEHUB_CONSOLE_URL__", "https://console.example.org")
    expect(await served("/")).toContain("\"https://console.example.org/hosted-comments.js\"")
    vi.stubGlobal("__VITEHUB_APP_BASE_URL__", "/shop/")
    expect(await served("/shop/recipe")).toContain('data-vitehub-base="/shop"')
  })

  it("gives the loader the nonce of the page policy and keeps the cache policy", async () => {
    const response = await withHostedComments(new Request(`${app}/`), html(page, { "cache-control": "public, max-age=60", "content-security-policy": "script-src 'nonce-abc123' 'strict-dynamic'" }))
    expect(response.headers.get("cache-control")).toBe("public, max-age=60")
    expect(await response.text()).toContain("<script data-vitehub-hosted-comments nonce=\"abc123\" data-vitehub-page-tools ")
  })

  it("adds no loader to an app without Console keys, to other responses, or below /_vitehub", async () => {
    expect(await served("/_vitehub/site")).toBe(page)
    expect(await served("/", new Response(page, { headers: { "content-type": "application/json" } }))).toBe(page)
    expect(await served("/", html(page), { headers: { "x-forwarded-host": "localhost:3000" } })).toBe(page)
    expect(await (await withHostedComments(new Request("http://localhost:3000/"), html())).text()).toBe(page)
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { url: app })
    expect(await (await withHostedComments(new Request("https://abc-cocina.example.com/"), html())).text()).toBe(page)
    vi.stubEnv("VITEHUB_CONSOLE_KEY_CONSOLE_0A1B2C3D", "")
    expect(await served("/")).toBe(page)
  })

  it("adds the loader to a prerendered page, and only once", async () => {
    const prerendered = await (await withHostedComments(new Request("http://localhost/recetas", { headers: { "x-nitro-prerender": "/recetas" } }), html())).text()
    expect(prerendered).toContain("data-vitehub-hosted-comments")
    expect(await served("/recetas", html(prerendered))).toBe(prerendered)
  })

  it("reads only well-formed Console keys", () => {
    expect(hostedCommentsKeys({ ...key.env, OTHER: "x" })).toEqual([key.publicKey])
    expect(hostedCommentsKeys({ VITEHUB_CONSOLE_KEY_CONSOLE_0A1B2C3D: "not-a-key" })).toEqual([])
    expect(hostedCommentsKeys({ VITEHUB_CONSOLE_KEY_CI: key.publicKey })).toEqual([])
    expect(hostedCommentsKeys({})).toEqual([])
  })

  it("reflects env additions, rotations, blanks, deletions, and malformed keys immediately", async () => {
    const second = await consoleTestKey("CONSOLE_DEADBEEF")
    const third = await consoleTestKey("CONSOLE_00000001")
    const env: Record<string, unknown> = { OTHER: "x", VITEHUB_CONSOLE_KEY_CONSOLE_0A1B2C3D: key.publicKey }

    const firstResult = hostedCommentsKeys(env)
    expect(firstResult).toEqual([key.publicKey])
    firstResult.push("mutated")
    expect(hostedCommentsKeys(env)).toEqual([key.publicKey])

    env.VITEHUB_CONSOLE_KEY_CONSOLE_DEADBEEF = ` ${second.publicKey} `
    env.VITEHUB_CONSOLE_KEY_CONSOLE_00000001 = third.publicKey
    expect(hostedCommentsKeys(env)).toEqual([third.publicKey, key.publicKey, second.publicKey])

    env.VITEHUB_CONSOLE_KEY_CONSOLE_DEADBEEF = "not-a-key"
    expect(hostedCommentsKeys(env)).toEqual([])

    env.VITEHUB_CONSOLE_KEY_CONSOLE_DEADBEEF = "   "
    expect(hostedCommentsKeys(env)).toEqual([third.publicKey, key.publicKey])

    delete env.VITEHUB_CONSOLE_KEY_CONSOLE_00000001
    delete env.VITEHUB_CONSOLE_KEY_CONSOLE_0A1B2C3D
    expect(hostedCommentsKeys(env)).toEqual([])

    vi.stubEnv("VITEHUB_CONSOLE_KEY_CONSOLE_DEADBEEF", second.publicKey)
    expect(await served("/")).toContain(JSON.stringify(`${key.publicKey} ${second.publicKey}`))
    vi.stubEnv("VITEHUB_CONSOLE_KEY_CONSOLE_DEADBEEF", "")
    expect(await served("/")).toContain(JSON.stringify(key.publicKey))
    expect(await served("/")).not.toContain(second.publicKey)
  })

  it("wraps the fetch of the Nitro app and changes only HTML pages", async () => {
    const nitroApp = { fetch: async (request: Request) => request.url.endsWith(".json") ? Response.json({ ok: true }) : html() }
    viteHubConsoleHostedComments(nitroApp)
    expect(await (await nitroApp.fetch(new Request(`${app}/`))).text()).toContain("data-vitehub-hosted-comments")
    expect(await (await nitroApp.fetch(new Request(`${app}/data.json`))).json()).toEqual({ ok: true })
  })

  it("derives a weak ETag, short-circuits 304 without streaming, and invalidates on config or upstream ETag changes", async () => {
    let upstreamEtag = '"page-v1"'
    let cspNonce: string | undefined
    const cancel = vi.fn()
    const nitroApp = {
      fetch: async (request: Request) => {
        if (request.headers.has("if-none-match") || request.headers.has("if-modified-since")) {
          return new Response(null, { status: 304, headers: { etag: upstreamEtag } })
        }
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(page))
            controller.close()
          },
          cancel,
        }), {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "etag": upstreamEtag,
            "last-modified": "Mon, 02 Nov 2026 12:00:00 GMT",
            "content-length": String(page.length),
            "cache-control": "public, max-age=60",
            "vary": "Accept-Encoding",
            ...(cspNonce ? { "content-security-policy": `script-src 'nonce-${cspNonce}'` } : {}),
          },
        })
      },
    }
    viteHubConsoleHostedComments(nitroApp)

    const req = (headers: Record<string, string> = {}, method = "GET") =>
      nitroApp.fetch(new Request(`${app}/recetas`, { method, headers: { accept: "text/html", ...headers } }))

    const cold = await req()
    const etag = cold.headers.get("etag")
    expect(cold.status).toBe(200)
    expect(etag).toMatch(/^W\/"vh-[0-9a-f]{64}"$/)
    expect(cold.headers.has("content-length")).toBe(false)
    expect(cold.headers.has("last-modified")).toBe(false)
    expect(cold.headers.get("cache-control")).toBe("public, max-age=60")
    expect(cold.headers.get("vary")).toBe("Accept-Encoding")
    expect(await cold.text()).toContain("data-vitehub-hosted-comments")

    const rawUpstream = await req({ "if-none-match": '"page-v1"', "if-modified-since": "Mon, 02 Nov 2026 12:00:00 GMT" })
    expect(rawUpstream.status).toBe(200)
    expect(rawUpstream.headers.get("etag")).toBe(etag)
    expect(await rawUpstream.text()).toContain("data-vitehub-hosted-comments")

    const pipeSpy = vi.spyOn(ReadableStream.prototype, "pipeThrough")
    for (const inm of [etag!, etag!.slice(2), `"a,b", ${etag!}`, `"other", ${etag!.slice(2)}`, "*"]) {
      const hit = await req({ "if-none-match": inm })
      expect(hit.status).toBe(304)
      expect(hit.body).toBeNull()
      expect(hit.headers.get("etag")).toBe(etag)
      expect(hit.headers.get("cache-control")).toBe("public, max-age=60")
      expect(hit.headers.get("vary")).toBe("Accept-Encoding")
    }
    expect(pipeSpy).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalledTimes(5)
    pipeSpy.mockRestore()

    upstreamEtag = '"page-v2"'
    const updatedUpstream = await req({ "if-none-match": etag! })
    expect(updatedUpstream.status).toBe(200)
    expect(updatedUpstream.headers.get("etag")).not.toBe(etag)
    upstreamEtag = '"page-v1"'

    vi.stubGlobal("__VITEHUB_CONSOLE_URL__", "https://console-next.example.org")
    const updatedConsole = await req({ "if-none-match": etag! })
    expect(updatedConsole.status).toBe(200)
    expect(updatedConsole.headers.get("etag")).not.toBe(etag)
    expect(await updatedConsole.text()).toContain("https://console-next.example.org/hosted-comments.js")
    vi.unstubAllGlobals()

    vi.stubGlobal("__VITEHUB_APP_BASE_URL__", "/blog/")
    const updatedBase = await req({ "if-none-match": etag! })
    expect(updatedBase.status).toBe(200)
    expect(updatedBase.headers.get("etag")).not.toBe(etag)
    vi.unstubAllGlobals()

    const second = await consoleTestKey("CONSOLE_DEADBEEF")
    vi.stubEnv("VITEHUB_CONSOLE_KEY_CONSOLE_DEADBEEF", second.publicKey)
    const updatedKey = await req({ "if-none-match": etag! })
    expect(updatedKey.status).toBe(200)
    expect(updatedKey.headers.get("etag")).not.toBe(etag)
    vi.stubEnv("VITEHUB_CONSOLE_KEY_CONSOLE_DEADBEEF", "")

    cspNonce = "nonce-2"
    const updatedNonce = await req({ "if-none-match": etag! })
    expect(updatedNonce.status).toBe(200)
    expect(updatedNonce.headers.get("etag")).not.toBe(etag)
  })

  it("handles HEAD requests with derived ETag and 304 short-circuit", async () => {
    const cancel = vi.fn()
    const nitroApp = {
      fetch: async (request: Request) => new Response(
        request.url.endsWith("/streamed") ? new ReadableStream({ cancel }) : null,
        {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "etag": 'W/"page-head"',
            "content-length": "9999",
            "cache-control": "public, max-age=60",
            "vary": "Accept-Encoding",
          },
        },
      ),
    }
    viteHubConsoleHostedComments(nitroApp)

    const pipeSpy = vi.spyOn(ReadableStream.prototype, "pipeThrough")
    const head200 = await nitroApp.fetch(new Request(`${app}/`, { method: "HEAD", headers: { accept: "text/html" } }))
    const etag = head200.headers.get("etag")
    expect(head200.status).toBe(200)
    expect(head200.body).toBeNull()
    expect(etag).toMatch(/^W\/"vh-/)
    expect(head200.headers.has("content-length")).toBe(false)

    const head304 = await nitroApp.fetch(new Request(`${app}/streamed`, { method: "HEAD", headers: { accept: "text/html", "if-none-match": etag! } }))
    expect(head304.status).toBe(304)
    expect(head304.body).toBeNull()
    expect(head304.headers.get("etag")).toBe(etag)
    expect(cancel).toHaveBeenCalledOnce()
    expect(pipeSpy).not.toHaveBeenCalled()
    pipeSpy.mockRestore()
  })

  it("passes If-None-Match cleanly to upstream when Hosted Comments is disabled or for non-HTML requests", async () => {
    const upstream304 = (etag: string, type: string) =>
      new Response(null, { status: 304, headers: { "content-type": type, etag, "cache-control": "public, max-age=60" } })

    const seenConditions: Array<string | null> = []
    const nitroApp = {
      fetch: async (request: Request) => {
        seenConditions.push(request.headers.get("if-none-match"))
        if (request.headers.get("if-none-match") === '"upstream"') {
          return upstream304('"upstream"', request.url.endsWith(".json") ? "application/json" : "text/html; charset=utf-8")
        }
        return html(page, { etag: '"upstream"' })
      },
    }
    viteHubConsoleHostedComments(nitroApp)

    for (const accept of [undefined, "*/*", "application/json", "text/css,*/*;q=0.1", "text/html;q=0"]) {
      const headers = new Headers({ "if-none-match": '"upstream"' })
      if (accept) headers.set("accept", accept)
      const res = await nitroApp.fetch(new Request(`${app}/data.json`, { headers }))
      expect(res.status).toBe(304)
      expect(res.headers.get("etag")).toBe('"upstream"')
    }

    const vitehubPath = await nitroApp.fetch(new Request(`${app}/_vitehub/site`, { headers: { accept: "text/html", "if-none-match": '"upstream"' } }))
    expect(vitehubPath.status).toBe(304)

    const loopback = await nitroApp.fetch(new Request("http://localhost:3000/", { headers: { accept: "text/html", "if-none-match": '"upstream"' } }))
    expect(loopback.status).toBe(304)

    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", { url: app })
    const preview = await nitroApp.fetch(new Request("https://preview.example.com/", { headers: { accept: "text/html", "if-none-match": '"upstream"' } }))
    expect(preview.status).toBe(304)
    vi.unstubAllGlobals()

    vi.stubEnv("VITEHUB_CONSOLE_KEY_CONSOLE_0A1B2C3D", "")
    const disabled = await nitroApp.fetch(new Request(`${app}/`, { headers: { accept: "text/html", "if-none-match": '"upstream"' } }))
    expect(disabled.status).toBe(304)
    expect(disabled.headers.get("etag")).toBe('"upstream"')
    expect(seenConditions.every(value => value === '"upstream"')).toBe(true)
  })

  it("skips derived ETag and 304 for Set-Cookie, private/no-store, credentialed, or untagged HTML responses", async () => {
    for (const { reqHeaders, resHeaders } of [
      { reqHeaders: {}, resHeaders: { "etag": '"v1"', "set-cookie": "session=abc" } },
      { reqHeaders: {}, resHeaders: { "etag": '"v1"', "cache-control": "private, max-age=60" } },
      { reqHeaders: {}, resHeaders: { "etag": '"v1"', "cache-control": "no-store" } },
      { reqHeaders: { cookie: "a=1" }, resHeaders: { etag: '"v1"' } },
      { reqHeaders: { authorization: "Bearer token" }, resHeaders: { etag: '"v1"' } },
      { reqHeaders: {}, resHeaders: {} },
    ]) {
      const response = await withHostedComments(
        new Request(`${app}/`, { headers: { accept: "text/html", ...reqHeaders } }),
        html(page, resHeaders),
        "*",
      )
      expect(response.status).toBe(200)
      expect(response.headers.has("etag")).toBe(false)
      expect(await response.text()).toContain("data-vitehub-hosted-comments")
    }
  })

  it("handles immutable request headers (Cloudflare Workers) during conditional revalidation", async () => {
    const nitroApp = {
      fetch: async (request: Request) => {
        if (request.headers.has("if-none-match")) return new Response(null, { status: 304 })
        return html(page, { etag: '"cf-page"', "cache-control": "public, max-age=60" })
      },
    }
    viteHubConsoleHostedComments(nitroApp)

    const etag = (await nitroApp.fetch(new Request(`${app}/`, { headers: { accept: "text/html" } }))).headers.get("etag")!
    const immutable = new Request(`${app}/`, { headers: { accept: "text/html", "if-none-match": etag } })
    vi.spyOn(immutable.headers, "delete").mockImplementation(() => {
      throw new TypeError("Can't modify immutable headers.")
    })
    const hit = await nitroApp.fetch(immutable)
    expect(hit.status).toBe(304)
    expect(hit.headers.get("etag")).toBe(etag)
    expect(immutable.headers.get("if-none-match")).toBe(etag)
  })

  it("lets outer compression revalidate HTML without an upstream ETag", async () => {
    let body = page.repeat(100)
    const h3 = new H3()
    h3.get("/", (event) => {
      expect(event.req.headers.has("if-none-match")).toBe(false)
      return html(body)
    })
    viteHubConsoleHostedComments({ h3 })
    const compressor = createCompressor()
    async function load(etag?: string) {
      const request = new Request(`${app}/`, { headers: { accept: "text/html", "accept-encoding": "br, gzip" } })
      if (etag) request.headers.set("if-none-match", etag)
      return (await compressor.respondWithDecision(request, await h3.fetch(request))).response
    }

    const cold = await load()
    const etag = cold.headers.get("etag")
    expect(etag).toBeTruthy()
    const hit = await load(etag!)
    expect(hit.status).toBe(304)
    expect(hit.body).toBeNull()
    body = body.replace("Alioli", "Gazpacho")
    const changed = await load(etag!)
    expect(changed.status).toBe(200)
    expect(changed.headers.get("etag")).not.toBe(etag)
  })

  it("short-circuits 304 before @vite-hub/compress with zero compression or HTML transform work", async () => {
    const largePage = `<!doctype html><html><body>${"<p>Alioli</p>".repeat(500)}</body></html>`
    const h3 = new H3()
    h3.get("/", () => html(largePage, { "etag": '"large-v1"', "cache-control": "public, max-age=60" }))
    const nitroApp = { h3, fetch: (request: Request) => h3.fetch(request) }
    viteHubConsoleHostedComments(nitroApp)
    const compressor = createCompressor()

    const coldReq = new Request(`${app}/`, { headers: { accept: "text/html", "accept-encoding": "br, gzip" } })
    const cold = await compressor.respondWithDecision(coldReq, await nitroApp.fetch(coldReq))
    const etag = cold.response.headers.get("etag")
    expect(cold.response.status).toBe(200)
    expect(cold.decision).toBe("br")
    expect(cold.response.headers.get("vary")).toBe("Accept-Encoding")
    expect(etag).toMatch(/^W\/"vh-/)

    const pipeSpy = vi.spyOn(ReadableStream.prototype, "pipeThrough")
    const revalidateReq = new Request(`${app}/`, { headers: { accept: "text/html", "accept-encoding": "br, gzip", "if-none-match": etag! } })
    const hit = await compressor.respondWithDecision(revalidateReq, await nitroApp.fetch(revalidateReq))
    expect(hit.response.status).toBe(304)
    expect(hit.decision).toBe("passthrough")
    expect(hit.response.body).toBeNull()
    expect(hit.response.headers.get("etag")).toBe(etag)
    expect(hit.response.headers.get("cache-control")).toBe("public, max-age=60")
    expect(hit.response.headers.get("vary")).toBe("Accept-Encoding")
    expect(pipeSpy).not.toHaveBeenCalled()
    pipeSpy.mockRestore()
  })
})
