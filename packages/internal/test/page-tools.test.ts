import { brotliCompressSync, gzipSync } from "node:zlib"

import { H3 } from "h3"
import { NodeRequest } from "srvx/node"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { viteHubPageToolsIndexHtml } from "../src/build/page-tools.ts"
import { pageToolsHtmlTransform } from "../src/runtime/page-tools-html.ts"
import { hasViteHubPageToolsHint, injectPageToolsLoader, injectViteHubPageScript, installViteHubPageTools, registerViteHubPageAccount, registerViteHubPageTool, respondViteHubPageSession, scriptNonce, stripViteHubPageConditions, viteHubPageSessionHandler, viteHubPageToolAllows } from "../src/runtime/page-tools.ts"
import { readViteHubPageSession, viteHubPageSessionHandoffKey, viteHubPageSessionHandoffScript, viteHubPageToolsInlineScript, viteHubPageToolsLoader } from "../src/runtime/page-tools-shared.ts"

import type { IncomingMessage } from "node:http"

import type { ViteHubPageTool } from "../src/runtime/page-tools.ts"

function streamed(chunks: string[], type = "text/html; charset=utf-8"): Response {
  const encoder = new TextEncoder()
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  }), { headers: { "content-type": type, "content-length": "999" } })
}

function tool(id: string, people: string[]): ViteHubPageTool {
  return {
    id,
    label: id.toUpperCase(),
    icon: `i-lucide-${id}`,
    script: `/${id}.js`,
    allowed: async ({ request }) => people.some(person => request.headers.get("cookie")?.includes(`person=${person}`)),
  }
}

const comments = tool("comments", ["ada", "ben"])
const pill = { ...tool("console", ["ada"]), hotkey: "k" }
const loaderTag = `<script type="module" src="${viteHubPageToolsLoader}" data-vitehub-page-tools></script>`
const bootstrap = viteHubPageToolsInlineScript("")

function runBootstrap(html: string, search: string, cookie: string): string[] {
  const body = /<script type="module"[^>]*data-vitehub-page-tools>([^<]*)<\/script>/.exec(html)?.[1]
  expect(body).toBeDefined()
  const imported: string[] = []
  const run = new Function("location", "document", "load", body!.replace("import(", "load("))
  run({ search }, { cookie }, (script: string) => imported.push(script))
  return imported
}

function nitro3App(html = "<html><body>Page</body></html>") {
  const app = {
    calls: 0,
    fetch(_request: Request): Response {
      app.calls++
      return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } })
    },
  }
  return app
}

beforeEach(() => {
  Reflect.deleteProperty(globalThis, Symbol.for("vitehub.page-tools"))
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("hasViteHubPageToolsHint", () => {
  it("reads ?vitehub and the vitehub-tools cookie, never on Console or API paths", () => {
    const hint = (url: string, cookie = "") => hasViteHubPageToolsHint(new Request(url, { headers: { cookie } }))
    expect(hint("http://site.test/pricing?vitehub")).toBe(true)
    expect(hint("http://site.test/pricing?vitehub=comments")).toBe(true)
    expect(hint("http://site.test/", "a=1; vitehub-tools=1")).toBe(true)
    expect(hint("http://site.test/")).toBe(false)
    expect(hint("http://site.test/", "vitehub-tools=0")).toBe(false)
    expect(hint("http://site.test/", "vitehub_session=1")).toBe(true)
    expect(hint("http://site.test/", "vitehub_session=1; vitehub-tools=0")).toBe(false)
    expect(hint("http://site.test/_vitehub/content?vitehub", "vitehub-tools=1")).toBe(false)
    expect(hint("http://site.test/api/x?vitehub", "vitehub-tools=1")).toBe(false)
  })
})

describe("injectPageToolsLoader", () => {
  it("adds one loader tag before </body>, also when the tag spans two chunks", async () => {
    const response = injectPageToolsLoader(streamed(["<html><body><h1>Hi</h1></bo", "dy></html>"]))
    expect(await response.text()).toBe(`<html><body><h1>Hi</h1>${loaderTag}</body></html>`)
    expect(response.headers.get("content-length")).toBeNull()
    expect(response.headers.get("cache-control")).toBe("private, no-store")
  })

  it.each([
    { encoding: "gzip", compress: gzipSync },
    { encoding: "br", compress: brotliCompressSync },
  ])("leaves $encoding HTML and its headers unchanged", async ({ encoding, compress }) => {
    const bytes = new Uint8Array(compress("<html><body>Page</body></html>"))
    const response = new Response(bytes, { headers: {
      "content-type": "text/html; charset=utf-8",
      "content-encoding": encoding,
      "content-length": String(bytes.length),
      "cache-control": "public, max-age=3600",
    } })
    const headers = [...response.headers]
    const injected = injectPageToolsLoader(response)
    expect(injected).toBe(response)
    expect([...injected.headers]).toEqual(headers)
    expect(new Uint8Array(await injected.arrayBuffer())).toEqual(bytes)
  })

  it("still injects HTML with identity content encoding", async () => {
    const response = streamed(["<body>Page</body>"])
    response.headers.set("content-encoding", "identity")
    expect(await injectPageToolsLoader(response).text()).toBe(`<body>Page${loaderTag}</body>`)
  })

  it("preserves astral characters at the retained tail boundary", async () => {
    const response = injectPageToolsLoader(streamed(["<body>😀1234567", "</body>"]))
    expect(await response.text()).toBe(`<body>😀1234567${loaderTag}</body>`)
  })

  it("gives the loader the nonce of the page's Content Security Policy, which 'strict-dynamic' needs", async () => {
    const policy = "default-src 'self'; script-src 'self' 'strict-dynamic' 'nonce-a1B2+c/3=='; style-src 'self' 'nonce-style'"
    expect(scriptNonce(new Headers({ "content-security-policy": policy }))).toBe("a1B2+c/3==")
    expect(scriptNonce(new Headers({ "content-security-policy": "default-src 'self' 'nonce-xyz'" }))).toBe("xyz")
    expect(scriptNonce(new Headers({ "content-security-policy": "script-src-elem 'nonce-elem'; script-src 'nonce-other'" }))).toBe("elem")
    expect(scriptNonce(new Headers())).toBeUndefined()
    const page = new Response("<body></body>", { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": policy } })
    expect(await injectPageToolsLoader(page).text()).toBe(`<body><script type="module" src="${viteHubPageToolsLoader}" nonce="a1B2+c/3==" data-vitehub-page-tools></script></body>`)
  })

  it.each([
    ["script-src 'self'", ""],
    ["script-src 'nonce-n1' 'strict-dynamic'", " nonce=\"n1\""],
    ["script-src-elem 'nonce-n2'; script-src 'none'", " nonce=\"n2\""],
  ])("replaces the SPA inline check with one external loader under %s", async (policy, nonce) => {
    const page = viteHubPageToolsIndexHtml("<body>Page</body>", "/portal/")!
    for (const chunks of [[page], [...page]]) {
      const response = streamed(chunks)
      response.headers.set("content-security-policy", policy)
      const html = await injectPageToolsLoader(response, "/portal").text()
      expect(html).toBe(`<body>Page<script type="module" src="/portal${viteHubPageToolsLoader}"${nonce} data-vitehub-page-tools></script></body>`)
    }
    const external = streamed([loaderTag])
    external.headers.set("content-security-policy", policy)
    expect(await injectPageToolsLoader(external).text()).toBe(loaderTag)
  })

  it.each(["script-src 'self'", "default-src 'self'"])("replaces the generated check under meta CSP %s without a response CSP header", async (policy) => {
    const head = `<head><meta http-equiv="Content-Security-Policy" content="${policy}"></head>`
    const page = viteHubPageToolsIndexHtml(`${head}<body>Page</body>`, "/portal/")!
    for (const chunks of [[page], [...page]]) {
      const response = streamed(chunks)
      expect(response.headers.has("content-security-policy")).toBe(false)
      expect(await injectPageToolsLoader(response, "/portal").text()).toBe(`${head}<body>Page${loaderTag.replace('src="/_vitehub', 'src="/portal/_vitehub')}</body>`)
    }
  })

  it("appends the loader to HTML without a body tag, and leaves other responses alone", async () => {
    expect(await injectPageToolsLoader(streamed(["<h1>Hi</h1>"])).text()).toBe(`<h1>Hi</h1>${loaderTag}`)
    const json = streamed(["{}"], "application/json")
    expect(injectPageToolsLoader(json)).toBe(json)
    const missing = new Response("<body></body>", { headers: { "content-type": "text/html; charset=utf-8" }, status: 404 })
    expect(injectPageToolsLoader(missing)).toBe(missing)
  })

  it.each([
    ["comment", "<!-- ", " -->"],
    ["textarea", "<textarea>", "</textarea>"],
    ["title", "<title>", "</title>"],
    ["style", "<style>", "</style>"],
    ["script example", '<script>const example = "', '"</script>'],
    ["attribute", '<div title=\'', "'></div>"],
    ["nested template", "<template><template>", "</template></template>"],
  ])("preserves an inert generated opening tag in %s", async (name, before, after) => {
    const opening = '<script type="module" data-vitehub-page-tools>'
    const check = viteHubPageToolsIndexHtml("", "/portal/")!
    const snippets = name === "nested template" ? [check] : [opening, check]
    for (const snippet of snippets) {
      const content = `<body>${before}${snippet}${after}<p>Unrelated tail 🐸</p>`
      const page = `${content}</body>`
      for (const chunks of [[page], [...page]]) {
        expect(await injectPageToolsLoader(streamed(chunks)).text()).toBe(`${content}${loaderTag}</body>`)
      }
    }
  })

  it("ignores inert markers before replacing the active SPA check at every split", async () => {
    const check = viteHubPageToolsIndexHtml("", "/portal/")!
    const before = `<body><!-- ${check} --><template>${check}</template><textarea>${check}</textarea>`
    const page = `${before}${check}</body>`
    const external = loaderTag.replace('src="/_vitehub', 'src="/portal/_vitehub')
    for (let split = 0; split <= page.length; split++) {
      expect(await injectPageToolsLoader(streamed([page.slice(0, split), page.slice(split)]), "/portal").text()).toBe(`${before}${external}</body>`)
    }
  })

  it("retains an unfinished marked script instead of discarding the response tail", async () => {
    const page = '<body><script type="module" data-vitehub-page-tools>unfinished 🐸'
    expect(await injectPageToolsLoader(streamed([...page])).text()).toBe(page)
  })

  it("preserves a marked inline script whose content was not generated by ViteHub", async () => {
    const page = '<body><script type="module" data-vitehub-page-tools>console.log("keep")</script></body>'
    expect(await injectPageToolsLoader(streamed([...page])).text()).toBe(page)
  })
})

describe("installViteHubPageTools on Nitro 3", () => {
  it("adds the loader after Nitro captured its fetch during async startup", async () => {
    const h3 = { fetch: (_request: Request) => streamed(["<body>Post</body>"]) }
    const app = { h3, fetch: (request: Request) => h3.fetch(request) }
    const serve = app.fetch
    registerViteHubPageTool(app, comments)
    installViteHubPageTools(app)
    const page = await serve(new Request("http://site.test/posts/a?vitehub"))
    expect(await page.text()).toContain(loaderTag)
  })

  it("returns a response that is not an HTML page without reading its body or the request URL", async () => {
    const reads = { body: 0, url: 0 }
    class CountedResponse extends Response {
      override get body() {
        reads.body++
        return super.body
      }
    }
    class CountedRequest extends Request {
      override get url() {
        reads.url++
        return super.url
      }
    }
    for (const response of [Response.json({ ok: true }), new Response("hello"), new Response("<body>Gone</body>", { status: 404, headers: { "content-type": "text/html; charset=utf-8" } })]) {
      const original = new CountedResponse(response.body, response)
      const app = { fetch: (_request: Request) => original }
      registerViteHubPageTool(app, comments)
      installViteHubPageTools(app)
      expect(await app.fetch(new CountedRequest("http://site.test/"))).toBe(original)
    }
    expect(reads).toEqual({ body: 0, url: 0 })
  })

  it.each(["", "?vitehub"])("uses a meta-only CSP nonce for a new page tools script with %s", async (search) => {
    const head = '<head><meta content="script-src \'nonce-meta-nonce\' \'strict-dynamic\'" HTTP-EQUIV="Content-Security-Policy"></head>'
    const html = `${head}<body>Page</body>`
    for (const chunks of [[html], [...html]]) {
      const app = { fetch: (_request: Request) => streamed(chunks) }
      registerViteHubPageTool(app, comments)
      installViteHubPageTools(app)
      const page = await app.fetch(new Request(`http://site.test/${search}`))
      const tag = search ? loaderTag.replace(" data-vitehub", ' nonce="meta-nonce" data-vitehub') : viteHubPageToolsInlineScript("", "meta-nonce")
      expect(await page.text()).toBe(`${head}<body>Page${tag}</body>`)
    }
  })

  it.each(["", "?vitehub"])("preserves byte HTML without an HTTP charset for requests with %s", async (search) => {
    const bytes = Buffer.from('<meta charset="windows-1252"><body>café</body>', "latin1")
    const original = new Response(bytes, { headers: { "content-type": "text/html", etag: "old", "cache-control": "public, max-age=60" } })
    const app = { fetch: (_request: Request) => original }
    registerViteHubPageTool(app, comments)
    installViteHubPageTools(app)
    const page = await app.fetch(new Request(`http://site.test/${search}`))
    expect(page).toBe(original)
    expect(new Uint8Array(await page.arrayBuffer())).toEqual(new Uint8Array(bytes))
    expect([...page.headers]).toEqual([...original.headers])
  })

  it.each(["", "?vitehub"])("preserves a generated bootstrap's meta-CSP nonce for requests with %s", async (search) => {
    const head = '<head><meta http-equiv="Content-Security-Policy" content="script-src \'nonce-meta-nonce\' \'strict-dynamic\'"></head>'
    const html = `${head}<body>Page${viteHubPageToolsInlineScript("/portal", "meta-nonce")}</body>`
    for (const chunks of [[html], [...html]]) {
      const app = { fetch: (_request: Request) => streamed(chunks) }
      registerViteHubPageTool(app, comments)
      installViteHubPageTools(app, { base: "/portal" })
      const page = await app.fetch(new Request(`http://site.test/portal/${search}`))
      const tag = search ? loaderTag.replace('src="/_vitehub', 'src="/portal/_vitehub').replace(" data-vitehub", ' nonce="meta-nonce" data-vitehub') : viteHubPageToolsInlineScript("/portal", "meta-nonce")
      expect(await page.text()).toBe(`${head}<body>Page${tag}</body>`)
    }
  })

  it.each(["", "?vitehub"])("preserves legacy-encoded HTML for requests with %s", async (search) => {
    const bytes = Buffer.from("<body>café</body>", "latin1")
    const original = new Response(bytes, { headers: { "content-type": "text/html; charset=iso-8859-1", etag: "old", "cache-control": "public, max-age=60" } })
    const app = { fetch: (_request: Request) => original }
    registerViteHubPageTool(app, comments)
    installViteHubPageTools(app)
    const page = await app.fetch(new Request(`http://site.test/${search}`))
    expect(page).toBe(original)
    expect(new Uint8Array(await page.arrayBuffer())).toEqual(new Uint8Array(bytes))
    expect([...page.headers]).toEqual([...original.headers])
  })

  it.each(["", "?vitehub"])("refreshes a prerendered bootstrap's nonce for requests with %s", async (search) => {
    const html = `<body>Page${viteHubPageToolsInlineScript("/portal", "build-nonce")}</body>`
    const app = { fetch: (_request: Request) => {
      const page = streamed([...html])
      page.headers.set("content-security-policy", "script-src 'nonce-request-nonce' 'strict-dynamic'")
      return page
    } }
    registerViteHubPageTool(app, comments)
    installViteHubPageTools(app, { base: "/portal" })
    const page = await app.fetch(new Request(`http://site.test/portal/${search}`))
    const tag = search ? loaderTag.replace('src="/_vitehub', 'src="/portal/_vitehub').replace(" data-vitehub", ' nonce="request-nonce" data-vitehub') : viteHubPageToolsInlineScript("/portal", "request-nonce")
    expect(await page.text()).toBe(`<body>Page${tag}</body>`)
  })

  it.each(["", "?vitehub"])("does not validate transformed HTML against an upstream representation with %s", async (search) => {
    const app = { fetch: (request: Request) => {
      if (request.headers.has("if-none-match") || request.headers.has("if-modified-since")) return new Response(null, { status: 304 })
      return new Response("<body>Page</body>", { headers: { "content-type": "text/html; charset=utf-8", etag: '"page"', "last-modified": "Mon, 02 Nov 2026 12:00:00 GMT", "content-length": "17", "cache-control": "public, max-age=60" } })
    } }
    registerViteHubPageTool(app, comments)
    installViteHubPageTools(app)
    const request = new Request(`http://site.test/${search}`, { headers: { accept: "text/html;q=0.5,application/xhtml+xml,*/*;q=0.8", "if-none-match": '"page"', "if-modified-since": "Mon, 02 Nov 2026 12:00:00 GMT" } })
    const page = await app.fetch(request)
    expect(page.status).toBe(200)
    expect(await page.text()).toBe(`<body>Page${search ? loaderTag : bootstrap}</body>`)
    expect(page.headers.get("etag")).toEqual(search ? null : expect.stringMatching(/^W\/"vh-/))
    expect(page.headers.has("last-modified")).toBe(false)
    expect(page.headers.has("content-length")).toBe(false)
    expect(page.headers.get("cache-control")).toBe(search ? "private, no-store" : "public, max-age=60")
    expect(request.headers.has("if-none-match") || request.headers.has("if-modified-since")).toBe(false)
  })

  it("revalidates the installed bootstrap and cancels the upstream body on a hit", async () => {
    const cancel = vi.fn()
    let nonce = "first"
    let cacheControl = "public, max-age=60"
    const app = { fetch: (request: Request) => {
      expect(request.headers.has("if-none-match")).toBe(false)
      return new Response(new ReadableStream({ cancel }), { headers: {
        "content-type": "text/html; charset=utf-8", etag: '"page"', "cache-control": cacheControl,
        vary: "Accept-Encoding", "content-security-policy": `script-src 'nonce-${nonce}'`,
      } })
    } }
    registerViteHubPageTool(app, comments)
    installViteHubPageTools(app)
    const request = (etag?: string, path = "/") => app.fetch(new Request(`http://site.test${path}`, {
      headers: { accept: "text/html", ...(etag ? { "if-none-match": etag } : {}) },
    }))

    const first = await request()
    const etag = first.headers.get("etag")
    expect(etag).toMatch(/^W\/"vh-/)
    const repeat = await request(`"unrelated,tag", ${etag?.slice(2)}`)
    expect(repeat.status).toBe(304)
    expect(repeat.body).toBeNull()
    expect(repeat.headers.get("etag")).toBe(etag)
    expect(repeat.headers.get("cache-control")).toBe(cacheControl)
    expect(repeat.headers.get("vary")).toBe("Accept-Encoding")
    expect(cancel).toHaveBeenCalledOnce()

    nonce = "next"
    const changed = await request(etag ?? undefined)
    expect(changed.status).toBe(200)
    expect(changed.headers.get("etag")).not.toBe(etag)

    const loader = await request(etag ?? undefined, "/?vitehub")
    expect(loader.status).toBe(200)
    expect(loader.headers.get("cache-control")).toBe("private, no-store")
    expect(loader.headers.has("etag")).toBe(false)

    cacheControl = "private, no-store"
    const uncacheable = await request("*")
    expect(uncacheable.status).toBe(200)
    expect(uncacheable.headers.has("etag")).toBe(false)
  })

  it.each([undefined, "*/*", "text/css,*/*;q=0.1", "application/rss+xml", "application/rss+xml, text/html;q=0", "text/html; Q=0.000, */*;q=1"])("keeps conditional requests for non-HTML resources on ordinary paths with Accept %s", async (accept) => {
    const headers = new Headers({ "if-none-match": '"resource"', "if-modified-since": "Mon, 02 Nov 2026 12:00:00 GMT" })
    if (accept) headers.set("accept", accept)
    const original = new Response(null, { status: 304, headers: { "content-type": "application/rss+xml", etag: '"resource"', "cache-control": "public, max-age=60" } })
    const app = { fetch: (request: Request) => {
      expect([...request.headers]).toEqual([...headers])
      return original
    } }
    registerViteHubPageTool(app, comments)
    installViteHubPageTools(app)
    expect(await app.fetch(new Request("http://site.test/feed", { headers }))).toBe(original)
  })

  function conditionalApp() {
    const app = {
      requests: [] as Request[],
      fetch(request: Request): Response {
        app.requests.push(request)
        if (request.headers.has("if-none-match") || request.headers.has("if-modified-since")) return new Response(null, { status: 304 })
        return new Response("<body>Page</body>", { headers: { "content-type": "text/html; charset=utf-8", etag: '"page"' } })
      },
    }
    registerViteHubPageTool(app, comments)
    installViteHubPageTools(app)
    return app
  }

  it("removes validators from the Node.js request of srvx and passes that same request on", async () => {
    const headers = { host: "site.test", accept: "text/html", "if-none-match": '"page"', "if-modified-since": "Mon, 02 Nov 2026 12:00:00 GMT" }
    const request = new NodeRequest({ req: { method: "GET", url: "/guide/", headers, rawHeaders: Object.entries(headers).flat() } as unknown as IncomingMessage })
    const app = conditionalApp()
    const page = await app.fetch(request)
    expect(page.status).toBe(200)
    expect(await page.text()).toBe(`<body>Page${bootstrap}</body>`)
    expect(app.requests).toHaveLength(1)
    expect(app.requests[0]).toBe(request)
    expect(headers).not.toHaveProperty("if-none-match")
    expect(headers).not.toHaveProperty("if-modified-since")
  })

  it("copies a request whose headers cannot change, as on Cloudflare Workers", async () => {
    const request = new Request("http://site.test/guide/", { headers: { accept: "text/html", "if-none-match": '"page"' } })
    vi.spyOn(request.headers, "delete").mockImplementation(() => {
      throw new TypeError("Can't modify immutable headers.")
    })
    const app = conditionalApp()
    const page = await app.fetch(request)
    expect(page.status).toBe(200)
    expect(await page.text()).toBe(`<body>Page${bootstrap}</body>`)
    expect(app.requests[0]).not.toBe(request)
    expect(app.requests[0]!.url).toBe(request.url)
    expect(request.headers.get("if-none-match")).toBe('"page"')
  })

  it.each(["/api/page", "/_vitehub", "/outside"])("keeps conditional requests outside the page paths on %s", async (path) => {
    const app = { fetch: (request: Request) => new Response(null, { status: request.headers.has("if-none-match") ? 304 : 200 }) }
    registerViteHubPageTool(app, comments)
    installViteHubPageTools(app, { base: path === "/outside" ? "/portal" : "" })
    expect((await app.fetch(new Request(`http://site.test${path}`, { headers: { "if-none-match": '"page"' } }))).status).toBe(304)
  })

  it("adds exactly one loader tag for any number of tools, with one fetch wrapper", async () => {
    const app = nitro3App()
    registerViteHubPageTool(app, comments)
    installViteHubPageTools(app)
    registerViteHubPageTool(app, pill)
    installViteHubPageTools(app)
    const response = await app.fetch(new Request("http://site.test/?vitehub"))
    expect(await response.text()).toBe(`<html><body>Page${loaderTag}</body></html>`)
    expect(app.calls).toBe(1)
    const cookie = await app.fetch(new Request("http://site.test/guide", { headers: { cookie: "vitehub-tools=1" } }))
    expect(await cookie.text()).toBe(`<html><body>Page${loaderTag}</body></html>`)
  })

  it("wraps fetch once when it is installed twice", async () => {
    const app = nitro3App()
    installViteHubPageTools(app)
    const wrapped = app.fetch
    installViteHubPageTools(app)
    expect(app.fetch).toBe(wrapped)
    registerViteHubPageTool(app, comments)
    expect(await (await app.fetch(new Request("http://site.test/?vitehub"))).text()).toBe(`<html><body>Page${loaderTag}</body></html>`)
  })

  it("adds nothing without a registered tool, and the bootstrap without the hint, and keeps the page cacheable", async () => {
    const app = nitro3App()
    installViteHubPageTools(app)
    const none = await app.fetch(new Request("http://site.test/?vitehub"))
    expect(await none.text()).toBe("<html><body>Page</body></html>")
    registerViteHubPageTool(app, comments)
    const response = await app.fetch(new Request("http://site.test/"))
    expect(await response.text()).toBe(`<html><body>Page${bootstrap}</body></html>`)
    expect(response.headers.get("cache-control")).toBeNull()
  })

  it("adds the bootstrap to prerendered pages, once, and it loads the loader only with the hint", async () => {
    const spa = nitro3App(`<html><body>App${viteHubPageToolsInlineScript("/docs/")}</body></html>`)
    registerViteHubPageTool(spa, comments)
    installViteHubPageTools(spa, { base: "/docs/" })
    const page = await spa.fetch(new Request("http://site.test/docs/guide", { headers: { "x-nitro-prerender": "/docs/guide" } }))
    const html = await page.text()
    expect(html).toBe(`<html><body>App${viteHubPageToolsInlineScript("/docs/")}</body></html>`)
    expect(runBootstrap(html, "", "")).toEqual([])
    expect(runBootstrap(html, "", "theme=dark; vitehub-tools=0")).toEqual([])
    expect(runBootstrap(html, "?vitehub", "")).toEqual([`/docs${viteHubPageToolsLoader}`])
    expect(runBootstrap(html, "", "vitehub-tools=1")).toEqual([`/docs${viteHubPageToolsLoader}`])
    expect(runBootstrap(html, "", "vitehub_session=1")).toEqual([`/docs${viteHubPageToolsLoader}`])
    expect(runBootstrap(html, "", "vitehub_session=1; vitehub-tools=0")).toEqual([])
  })

  it("gives the bootstrap the nonce of the page's Content Security Policy", async () => {
    const app = { fetch: () => new Response("<body>Page</body>", { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": "script-src 'strict-dynamic' 'nonce-n2'" } }) }
    registerViteHubPageTool(app, comments)
    installViteHubPageTools(app)
    expect(await (await app.fetch(new Request("http://site.test/"))).text()).toBe(`<body>Page${viteHubPageToolsInlineScript("", "n2")}</body>`)
  })

  it("answers the session for the Request that the Nitro 3 app bound", async () => {
    const app = nitro3App()
    registerViteHubPageTool(app, comments)
    installViteHubPageTools(app)
    const request = new Request("http://site.test/_vitehub/page/tools", { headers: { cookie: "person=ada" } })
    await app.fetch(request)
    const response = await viteHubPageSessionHandler.fetch(request)
    expect(response.status).toBe(200)
    expect((await response.json()).tools.map((tool: { id: string }) => tool.id)).toEqual(["comments"])
  })

  it("never adds the loader to Console or API routes", async () => {
    const app = nitro3App()
    registerViteHubPageTool(app, comments)
    installViteHubPageTools(app)
    for (const path of ["/_vitehub/content", "/api/x"]) {
      expect(await (await app.fetch(new Request(`http://site.test${path}?vitehub`))).text()).toBe("<html><body>Page</body></html>")
    }
  })
})

describe("the session in the page", () => {
  const lazyConsole: ViteHubPageTool = { ...pill, allowed: async ({ request }) => request.headers.get("cookie")?.includes("person=ada") ? "lazy" : false }
  const policy = "script-src 'strict-dynamic' 'nonce-n1'"

  function sessionApp(options: { render?: number, headers?: Record<string, string>, rules?: Record<string, unknown>, tools?: ViteHubPageTool[], copy?: boolean, handoff?: boolean, answer?: (request: Request) => Promise<Response> } = {}) {
    const app = {
      asked: [] as Request[],
      async fetch(request: Request): Promise<Response> {
        if (options.copy) request = new Request(request)
        Reflect.set(request, "context", { nitro: { errors: [] }, ...(options.rules ? { routeRules: options.rules } : {}) })
        if (new URL(request.url).pathname === "/_vitehub/page/tools") {
          app.asked.push(request)
          return await (options.answer ?? (async (inner: Request) => await respondViteHubPageSession(app, inner)))(request)
        }
        await new Promise(resolve => setTimeout(resolve, options.render ?? 20))
        return new Response("<html><body>Page</body></html>", { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": policy, ...options.headers } })
      },
    }
    for (const tool of options.tools ?? [comments, lazyConsole]) registerViteHubPageTool(app, tool)
    installViteHubPageTools(app)
    if (options.handoff !== false) installViteHubPageTools(app, { sessionHandoff: true })
    return app
  }

  function navigation(cookie: string | undefined, path = "/pricing"): Request {
    return new Request(`http://site.test${path}`, { headers: { accept: "text/html,application/xhtml+xml;q=0.9", "sec-fetch-site": "cross-site", ...(cookie ? { cookie } : {}) } })
  }

  const loader = loaderTag.replace(" data-vitehub", ' nonce="n1" data-vitehub')

  it("keeps the browser request by default even if every tool would allow the navigation credentials", async () => {
    const app = sessionApp({ handoff: false })
    expect(await (await app.fetch(navigation("person=ada; vitehub-tools=1"))).text()).toBe(`<html><body>Page${loader}</body></html>`)
    expect(app.asked).toHaveLength(0)
  })

  it("asks for the same explicit tool as the loader", async () => {
    const app = sessionApp()
    const html = await (await app.fetch(navigation("person=ada", "/pricing?vitehub=comments"))).text()
    expect(app.asked[0]?.url).toBe("http://site.test/_vitehub/page/tools?page=%2Fpricing&open=comments")
    expect(html).toContain('"open":"comments"')
  })

  it("hands the allowed tools to the loader in an inline script with the page's nonce, and preloads only the eager ones", async () => {
    const app = sessionApp()
    const page = await app.fetch(navigation("person=ada; vitehub-tools=1"))
    const handoff = {
      route: "/_vitehub/page/tools",
      page: "/pricing",
      session: { tools: [{ id: "comments", label: "COMMENTS", icon: "i-lucide-comments", script: "/comments.js" }, { id: "console", label: "CONSOLE", icon: "i-lucide-console", script: "/console.js", lazy: true, hotkey: "k" }] },
    }
    expect(page.headers.get("cache-control")).toBe("private, no-store")
    const html = await page.text()
    expect(html).toBe(`<html><body>Page${viteHubPageSessionHandoffScript(handoff, "n1")}<link rel="modulepreload" href="/comments.js" nonce="n1">${loader}</body></html>`)
    expect(app.asked).toHaveLength(1)
    const asked = app.asked[0]!
    expect(asked.url).toBe("http://site.test/_vitehub/page/tools?page=%2Fpricing")
    expect([asked.headers.get("cookie"), asked.headers.get("accept"), asked.headers.get("sec-fetch-site")]).toEqual(["person=ada; vitehub-tools=1", "application/json", "same-origin"])

    const script = /<script nonce="n1">(.*?)<\/script>/.exec(html)![1]!
    const key = Symbol.for(viteHubPageSessionHandoffKey)
    try {
      new Function(script)()
      expect(Reflect.get(globalThis, key)).toEqual(handoff)
    }
    finally { Reflect.deleteProperty(globalThis, key) }
  })

  it("keeps markup in tool fields inside the handoff script", () => {
    const script = viteHubPageSessionHandoffScript({ route: "/r", page: "/p", session: { tools: [{ id: "x", label: "</script><script>alert(1)</script>\u2028", icon: "", script: "/x.js" }] } })
    expect(script.match(/<\/script>/g)).toHaveLength(1)
    expect(script).not.toContain("\u2028")
  })

  it("gives no session and no preload to a visitor that every tool denies, or to an anonymous visitor", async () => {
    const denied = sessionApp()
    expect(await (await denied.fetch(navigation("person=cy; vitehub-tools=1"))).text()).toBe(`<html><body>Page${loader}</body></html>`)
    expect(denied.asked).toHaveLength(1)

    const anonymous = sessionApp()
    expect(await (await anonymous.fetch(navigation(undefined, "/pricing?vitehub"))).text()).toBe(`<html><body>Page${loader}</body></html>`)
    expect(anonymous.asked).toHaveLength(0)
  })

  it.each([
    { "cache-control": "public, max-age=0, s-maxage=60" },
    { "cache-control": "public" },
    { "cdn-cache-control": "max-age=60" },
    { "cloudflare-cdn-cache-control": "max-age=60" },
    { "surrogate-control": "max-age=60" },
  ])("never hands a session in a page that a shared cache may store (%j)", async (headers) => {
    const app = sessionApp({ headers })
    expect(await (await app.fetch(navigation("person=ada; vitehub-tools=1"))).text()).toBe(`<html><body>Page${loader}</body></html>`)
  })

  it.each([
    { isr: 60 },
    { isr: true },
    { swr: 60 },
    { cache: { maxAge: 60 } },
    { prerender: true },
  ])("never hands a session in a page whose route rules let a host or Nitro share it (%j)", async (rules) => {
    const app = sessionApp({ rules })
    expect(await (await app.fetch(navigation("person=ada; vitehub-tools=1"))).text()).toBe(`<html><body>Page${loader}</body></html>`)
  })

  it("hands the session in a page whose route rules share nothing, and none when Nitro did not handle the request itself", async () => {
    const app = sessionApp({ rules: { isr: false, cache: false, headers: { "x-frame-options": "DENY" } } })
    expect(await (await app.fetch(navigation("person=ada; vitehub-tools=1"))).text()).toContain(`Symbol.for(${JSON.stringify(viteHubPageSessionHandoffKey)})`)

    const copied = sessionApp({ copy: true })
    expect(await (await copied.fetch(navigation("person=ada; vitehub-tools=1"))).text()).toBe(`<html><body>Page${loader}</body></html>`)
  })

  it.each([
    { "netlify-cdn-cache-control": "public, max-age=60" },
    { "vercel-cdn-cache-control": "max-age=60" },
  ])("never hands a session in a page with a host's CDN cache header (%j)", async (headers) => {
    const app = sessionApp({ headers })
    expect(await (await app.fetch(navigation("person=ada; vitehub-tools=1"))).text()).toBe(`<html><body>Page${loader}</body></html>`)
  })

  it("gives the visitor checks the host's request context of the navigation, such as Cloudflare's cf", async () => {
    const certificate = { certPresented: "1", certVerified: "SUCCESS" }
    const seen: unknown[] = []
    const verified: ViteHubPageTool = { ...comments, allowed: async ({ request }) => {
      const cf: unknown = Reflect.get(request, "cf")
      seen.push(cf)
      return cf !== null && typeof cf === "object" && Reflect.get(Reflect.get(cf, "tlsClientAuth") ?? {}, "certVerified") === "SUCCESS"
    } }
    const app = sessionApp({ tools: [verified] })
    const request = navigation("person=ada; vitehub-tools=1")
    Object.defineProperty(request, "cf", { value: { tlsClientAuth: certificate } })
    const html = await (await app.fetch(request)).text()
    expect(seen).toEqual([{ tlsClientAuth: certificate }])
    expect(html).toContain(`Symbol.for(${JSON.stringify(viteHubPageSessionHandoffKey)})`)
  })

  it("hands a complete session that leaves out the tools and the account this visitor may not use, as the session route answers it", async () => {
    const app = sessionApp({ tools: [comments, pill, tool("content", ["ada"])] })
    registerViteHubPageAccount(app, async ({ request }) => request.headers.get("cookie")?.includes("person=ada") ? { name: "Ada", signOut: "/api/auth/sign-out" } : undefined)
    const html = await (await app.fetch(navigation("person=ben; vitehub-tools=1"))).text()
    const route = await (await respondViteHubPageSession(app, new Request("http://site.test/_vitehub/page/tools?page=%2Fpricing", { headers: { cookie: "person=ben; vitehub-tools=1" } }))).json()
    expect(route).toEqual({ tools: [{ id: "comments", label: "COMMENTS", icon: "i-lucide-comments", script: "/comments.js" }] })
    expect(html).toBe(`<html><body>Page${viteHubPageSessionHandoffScript({ route: "/_vitehub/page/tools", page: "/pricing", session: route }, "n1")}<link rel="modulepreload" href="/comments.js" nonce="n1">${loader}</body></html>`)
  })

  it.each([
    ["a visitor check throws", (app: object) => registerViteHubPageTool(app, { ...pill, allowed: async () => { throw new Error("down") } })],
    ["the account reader throws", (app: object) => registerViteHubPageAccount(app, async () => { throw new Error("down") })],
  ])("leaves the session to the loader when %s", async (_case, fail) => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const app = sessionApp({ tools: [comments] })
    fail(app)
    expect(await (await app.fetch(navigation("person=ada; vitehub-tools=1"))).text()).toBe(`<html><body>Page${loader}</body></html>`)
    expect(app.asked).toHaveLength(1)
  })

  it("leaves the session to the loader when the server's request may differ from the browser's", async () => {
    const proxied = sessionApp()
    const request = new Request("http://site.test/pricing", { headers: { accept: "text/html", cookie: "person=ada; vitehub-tools=1", "x-forwarded-proto": "https" } })
    expect(await (await proxied.fetch(request)).text()).toBe(`<html><body>Page${loader}</body></html>`)
    expect(proxied.asked).toHaveLength(0)
  })

  it.each([
    ["never answers", () => new Promise<Response>(() => {})],
    ["throws", async () => { throw new Error("down") }],
    ["answers 500", async () => Response.json({}, { status: 500 })],
    ["answers 202", async () => Response.json({ tools: [comments, pill] }, { status: 202 })],
    ["answers without a completion header", async () => Response.json({ tools: [{ id: "comments", label: "COMMENTS", icon: "i-lucide-comments", script: "/comments.js" }] })],
    ["answers no JSON", async () => new Response("<html>", { headers: { "content-type": "text/html" } })],
  ])("sends the whole page without the session when the session route %s", async (_case, answer) => {
    const app = sessionApp({ answer })
    const started = performance.now()
    const html = await (await app.fetch(navigation("person=ada; vitehub-tools=1"))).text()
    expect(performance.now() - started).toBeLessThan(1000)
    expect(html).toBe(`<html><body>Page${loader}</body></html>`)
    expect(app.asked).toHaveLength(1)
  })

  it("sends the page as soon as it renders, even before the session route answers", async () => {
    const answer = Promise.withResolvers<Response>()
    const app = sessionApp({ render: 0, answer: async () => await answer.promise })
    const html = await (await app.fetch(navigation("person=ada; vitehub-tools=1"))).text()
    expect(html).toBe(`<html><body>Page${loader}</body></html>`)
    answer.resolve(Response.json({ tools: [{ id: "comments", script: "/comments.js" }] }))
  })
})

describe("GET /_vitehub/page/tools", () => {
  const app = nitro3App()
  const session = async (cookie: string, headers: Record<string, string> = {}) => {
    const response = await respondViteHubPageSession(app, new Request("http://site.test/_vitehub/page/tools", { headers: { cookie, ...headers } }))
    return { response, body: await response.json() as { tools?: unknown[], account?: unknown, error?: { code: string } } }
  }

  it("returns the allowed tools with their display fields, and sets the hint cookie", async () => {
    registerViteHubPageTool(app, comments)
    registerViteHubPageTool(app, pill)
    const { response, body } = await session("person=ada")
    expect(body).toEqual({ tools: [
      { id: "comments", label: "COMMENTS", icon: "i-lucide-comments", script: "/comments.js" },
      { id: "console", label: "CONSOLE", icon: "i-lucide-console", hotkey: "k", script: "/console.js" },
    ] })
    expect(response.headers.get("cache-control")).toBe("private, no-store")
    expect(response.headers.get("set-cookie")).toBe("vitehub-tools=1; Path=/; Max-Age=2592000; SameSite=Lax")
  })

  it("marks a tool lazy for this visitor when its check answers lazy", async () => {
    registerViteHubPageTool(app, { ...comments, allowed: async () => "lazy" })
    const { body, response } = await session("person=ada")
    expect(body.tools).toEqual([{ id: "comments", label: "COMMENTS", icon: "i-lucide-comments", lazy: true, script: "/comments.js" }])
    expect(response.headers.get("set-cookie")).toContain("vitehub-tools=1")
  })

  it("returns only the tools that allow this visitor", async () => {
    registerViteHubPageTool(app, comments)
    registerViteHubPageTool(app, pill)
    const { body, response } = await session("person=ben")
    expect(body.tools).toEqual([{ id: "comments", label: "COMMENTS", icon: "i-lucide-comments", script: "/comments.js" }])
    expect(response.headers.get("set-cookie")).toContain("vitehub-tools=1")
  })

  it("sets the hint cookie to 0 when no tool allows the visitor, also when a check throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    registerViteHubPageTool(app, comments)
    registerViteHubPageTool(app, { ...pill, allowed: async () => { throw new Error("session store down") } })
    const { body, response } = await session("person=eve")
    expect(body).toEqual({ tools: [] })
    expect(response.headers.get("cache-control")).toBe("private, no-store")
    expect(response.headers.get("set-cookie")).toBe("vitehub-tools=0; Path=/; Max-Age=2592000; SameSite=Lax")
    expect(console.error).toHaveBeenCalledOnce()
  })

  it("rejects other sites before it runs any check", async () => {
    const allowed = vi.fn(async () => true)
    registerViteHubPageTool(app, { ...comments, allowed })
    for (const headers of [{ origin: "https://evil.test" }, { "sec-fetch-site": "cross-site" }]) {
      const { body, response } = await session("person=ada", headers)
      expect(response.status).toBe(403)
      expect(body.error?.code).toBe("VITEHUB_PAGE_TOOLS_CROSS_ORIGIN")
      expect(response.headers.get("set-cookie")).toBeNull()
      expect(response.headers.get("cache-control")).toBe("private, no-store")
    }
    expect(allowed).not.toHaveBeenCalled()
    expect((await session("person=ada", { origin: "http://site.test", "sec-fetch-site": "same-origin" })).body.tools).toHaveLength(1)
  })

  it("passes the Request of the session route to the checks", async () => {
    const seen: unknown[] = []
    const app = nitro3App()
    registerViteHubPageTool(app, { ...comments, allowed: async ({ request }) => {
      seen.push(request)
      return true
    } })
    installViteHubPageTools(app)
    const request = new Request("http://site.test/_vitehub/page/tools")
    await app.fetch(request)
    expect((await viteHubPageSessionHandler.fetch(request)).status).toBe(200)
    expect(seen).toEqual([request])
  })

  describe("the account of the pill", () => {
    const ada = { name: "Ada Lovelace", email: "ada@example.com", via: "console" as const, signOut: "/portal/api/auth/sign-out" }
    const signedIn = async ({ request }: { request: Request }) => request.headers.get("cookie")?.includes("person=ada") ? ada : undefined

    it("adds the signed-in person when a tool allows them, and never for an anonymous visitor", async () => {
      registerViteHubPageTool(app, { ...comments, allowed: async () => true })
      registerViteHubPageAccount(app, signedIn)
      expect((await session("person=ada")).body).toEqual({ tools: [expect.objectContaining({ id: "comments" })], account: ada })
      expect((await session("")).body).toEqual({ tools: [expect.objectContaining({ id: "comments" })] })
    })

    it("reads no account when no tool allows the visitor, so the pill stays away", async () => {
      const read = vi.fn(signedIn)
      registerViteHubPageTool(app, { ...comments, allowed: async () => false })
      registerViteHubPageAccount(app, read)
      expect((await session("person=ada")).body).toEqual({ tools: [] })
      expect(read).not.toHaveBeenCalled()
    })

    it("gives no account when the reader fails, and keeps the tools", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {})
      registerViteHubPageTool(app, comments)
      registerViteHubPageAccount(app, async () => { throw new Error("session store down") })
      expect((await session("person=ada")).body).toEqual({ tools: [expect.objectContaining({ id: "comments" })] })
      expect(console.error).toHaveBeenCalledOnce()
    })

    it("never sends a sign-out to another site, and keeps only web pictures", async () => {
      registerViteHubPageTool(app, comments)
      for (const signOut of ["https://evil.test/sign-out", "//evil.test/sign-out", "/\\evil.test/sign-out", "api/auth/sign-out"]) {
        registerViteHubPageAccount(app, async () => ({ ...ada, signOut }))
        expect((await session("person=ada")).body.account).toBeUndefined()
      }
      expect(readViteHubPageSession({ tools: [], account: { ...ada, image: "javascript:alert(1)" } }).account).toEqual(ada)
      expect(readViteHubPageSession({ tools: [], account: { ...ada, image: "https://avatars.example/ada.png" } }).account).toEqual({ ...ada, image: "https://avatars.example/ada.png" })
    })
  })
})

describe("page tools below an app base", () => {
  const baseTag = loaderTag.replace("src=\"/_vitehub", "src=\"/portal/_vitehub")

  it("skips Console and API paths below the base, and reads the hint on other pages", () => {
    const hint = (path: string) => hasViteHubPageToolsHint(new Request(`http://site.test${path}`), "/portal")
    expect(hint("/portal/blog?vitehub")).toBe(true)
    expect(hint("/portal/?vitehub")).toBe(true)
    expect(hint("/portal/_vitehub/content?vitehub")).toBe(false)
    expect(hint("/portal/api/x?vitehub")).toBe(false)
    expect(hint("/_vitehub/content?vitehub")).toBe(false)
  })

  it("gives the Nitro 3 loader tag the base that the owner passes", async () => {
    const app = nitro3App()
    registerViteHubPageTool(app, comments)
    installViteHubPageTools(app, { base: "/portal/" })
    expect(await (await app.fetch(new Request("http://site.test/portal/?vitehub"))).text()).toBe(`<html><body>Page${baseTag}</body></html>`)
    expect(await (await app.fetch(new Request("http://site.test/portal/_vitehub/content?vitehub"))).text()).toBe("<html><body>Page</body></html>")
  })

  it("adds no second loader to a page that has one, such as a single page app that Vite changed", async () => {
    const page = `<body>${loaderTag}</body>`
    expect(await injectPageToolsLoader(streamed([page])).text()).toBe(page)
    expect(await injectPageToolsLoader(streamed([page.slice(0, 30), page.slice(30)])).text()).toBe(page)
  })

  it("gives the tool scripts the base of the session route", async () => {
    const app = nitro3App()
    installViteHubPageTools(app)
    registerViteHubPageTool(app, comments)
    registerViteHubPageTool(app, { ...pill, script: "https://cdn.test/console.js" })
    const response = await respondViteHubPageSession(app, new Request("http://site.test/portal/_vitehub/page/tools", { headers: { cookie: "person=ada" } }))
    expect(await response.json()).toEqual({ tools: [
      expect.objectContaining({ id: "comments", script: "/portal/comments.js" }),
      expect.objectContaining({ id: "console", script: "https://cdn.test/console.js" }),
    ] })
  })
})

describe("per-app page tools", () => {
  it("isolates Nitro 3 loader injection and sessions across bundled copies, late registration and replacement", async () => {
    const makeApp = () => {
      const h3 = new H3().get("/_vitehub/page/tools", viteHubPageSessionHandler)
      h3.get("/", () => new Response("<body>Page</body>", { headers: { "content-type": "text/html; charset=utf-8" } }))
      return { fetch: (request: Request) => h3.fetch(request) }
    }
    const appA = makeApp()
    const appB = makeApp()
    const empty = makeApp()
    for (const app of [appA, appB, empty]) installViteHubPageTools(app)
    registerViteHubPageTool(appA, comments)
    vi.resetModules()
    const otherOwner = await import("../src/runtime/page-tools.ts")
    otherOwner.registerViteHubPageTool(appB, { ...comments, script: "/old.js" })
    otherOwner.registerViteHubPageTool(appB, { ...comments, script: "/b.js" })
    otherOwner.registerViteHubPageTool(appB, pill)
    const wrapped = appB.fetch
    otherOwner.installViteHubPageTools(appB)
    expect(appB.fetch).toBe(wrapped)
    const pages = await Promise.all([appA, appB, empty].map(async app => (await app.fetch(new Request("http://site.test/?vitehub"))).text()))
    expect(pages).toEqual([`<body>Page${loaderTag}</body>`, `<body>Page${loaderTag}</body>`, "<body>Page</body>"])
    const sessions = await Promise.all([appA, appB, empty].map(async app => (await app.fetch(new Request("http://site.test/_vitehub/page/tools", { headers: { cookie: "person=ada" } }))).json()))
    expect(sessions.map(session => session.tools.map((tool: { script: string }) => tool.script))).toEqual([["/comments.js"], ["/b.js", "/console.js"], []])
    const unbound = await otherOwner.viteHubPageSessionHandler.fetch(new Request("http://site.test/_vitehub/page/tools"))
    expect(unbound.status).toBe(503)
  })
})

describe("page tools behind another fetch wrapper", () => {
  it("binds the request that the routes get when an inner wrapper copies it", async () => {
    const requestHooks: ((event: unknown) => void)[] = []
    const hooks = { hook: (name: string, handler: (event: unknown) => void) => name === "request" && requestHooks.push(handler) }
    const h3 = new H3({ onRequest: (event) => { for (const handler of requestHooks) handler(event) } })
    h3.get("/_vitehub/page/tools", viteHubPageSessionHandler)
    h3.get("/allows", async event => Response.json(await viteHubPageToolAllows(event.req, "comments")))
    const inner = (request: Request) => h3.fetch(request)
    const app = { hooks, fetch: (request: Request) => inner(new Request(request.url, { headers: request.headers })) }
    registerViteHubPageTool(app, comments)
    installViteHubPageTools(app)
    const headers = { cookie: "person=ada" }
    const session = await app.fetch(new Request("http://site.test/_vitehub/page/tools", { headers }))
    expect(session.status).toBe(200)
    expect((await session.json()).tools.map((tool: { id: string }) => tool.id)).toEqual(["comments"])
    expect(await (await app.fetch(new Request("http://site.test/allows", { headers }))).json()).toBe(true)
  })
})

describe("mounted page tool exclusions", () => {
  it("applies a late base to Nitro 3 without changing another app", async () => {
    const app = nitro3App()
    const other = nitro3App()
    for (const candidate of [app, other]) {
      registerViteHubPageTool(candidate, comments)
      installViteHubPageTools(candidate)
    }
    const otherOwner = await import("../src/runtime/page-tools.ts")
    otherOwner.installViteHubPageTools(app, { base: "/portal/" })
    installViteHubPageTools(app)
    for (const path of ["/portal/_vitehub", "/portal/_vitehub/comments", "/portal/api", "/portal/api/data"]) {
      expect(await (await app.fetch(new Request(`http://site.test${path}?vitehub`))).text()).not.toContain("data-vitehub-page-tools")
      expect(await (await other.fetch(new Request(`http://site.test${path}?vitehub`))).text()).toContain("data-vitehub-page-tools")
    }
    expect(await (await app.fetch(new Request("http://site.test/portals/_vitehub?vitehub"))).text()).not.toContain("data-vitehub-page-tools")
    for (const path of ["/portal/pricing"]) {
      expect(await (await app.fetch(new Request(`http://site.test${path}?vitehub`))).text()).toContain("data-vitehub-page-tools")
    }
  })
})

describe("page tools on the public origin only", () => {
  const publicUrl = "https://drop.example.com"

  it("adds the pill and answers the page tools route only on the public origin", async () => {
    const app = nitro3App()
    registerViteHubPageTool(app, comments)
    installViteHubPageTools(app, { origins: [publicUrl] })

    const own = await app.fetch(new Request(`${publicUrl}/d/report?vitehub`))
    expect(await own.text()).toBe(`<html><body>Page${loaderTag}</body></html>`)
    expect(await (await app.fetch(new Request(`${publicUrl}/d/report`))).text()).toBe(`<html><body>Page${bootstrap}</body></html>`)
    const session = await app.fetch(new Request(`${publicUrl}/_vitehub/page/session`, { headers: { cookie: "person=ada" } }))
    expect(session.status).toBe(200)

    for (const origin of ["https://content.example.com", "https://abc-drop.example.com"]) {
      expect(await (await app.fetch(new Request(`${origin}/?vitehub`))).text()).toBe("<html><body>Page</body></html>")
      expect(await (await app.fetch(new Request(`${origin}/`))).text()).toBe("<html><body>Page</body></html>")
      const request = new Request(`${origin}/_vitehub/page/session`, { headers: { cookie: "person=ada" } })
      await app.fetch(request)
      const response = await viteHubPageSessionHandler.fetch(request)
      expect(response.status).toBe(404)
      expect((await response.json()).error.code).toBe("VITEHUB_PAGE_TOOLS_ORIGIN")
    }
  })

  it("matches the host that a proxy forwards, a loopback host, and the prerenderer", async () => {
    const app = nitro3App()
    registerViteHubPageTool(app, comments)
    installViteHubPageTools(app, { origins: [publicUrl] })
    const page = async (url: string, headers: Record<string, string> = {}) => (await app.fetch(new Request(url, { headers }))).text()

    expect(await page("http://drop.example.com/?vitehub")).toContain(loaderTag)
    expect(await page("http://10.0.0.4:3000/?vitehub", { "x-forwarded-host": "drop.example.com", "x-forwarded-proto": "https" })).toContain(loaderTag)
    expect(await page("http://10.0.0.4:3000/?vitehub", { "x-forwarded-host": "content.example.com" })).not.toContain("data-vitehub-page-tools")
    expect(await page("http://localhost:3000/?vitehub")).toContain(loaderTag)
    expect(await page("http://127.0.0.1:3000/?vitehub")).toContain(loaderTag)
    expect(await page("http://prerender.invalid/guide", { "x-nitro-prerender": "/guide" })).toContain(bootstrap)
  })

  it("reads the origins on each request when they are a function", async () => {
    const app = nitro3App()
    registerViteHubPageTool(app, comments)
    let origins: string[] = []
    installViteHubPageTools(app, { origins: () => origins })
    origins = [publicUrl]
    expect(await (await app.fetch(new Request(`${publicUrl}/?vitehub`))).text()).toContain(loaderTag)
    expect(await (await app.fetch(new Request("https://preview.example.com/?vitehub"))).text()).toBe("<html><body>Page</body></html>")
  })

  it("serves every origin without origins", async () => {
    const app = nitro3App()
    registerViteHubPageTool(app, comments)
    installViteHubPageTools(app, { origins: [] })
    expect(await (await app.fetch(new Request("https://content.example.com/?vitehub"))).text()).toBe(`<html><body>Page${loaderTag}</body></html>`)
  })
})

describe("pageToolsHtmlTransform streaming batching and chunk-boundary parity", () => {
  async function transformBytes(bytes: Uint8Array, chunkSize: number, loader = loaderTag, late?: (nonce: string | undefined) => string) {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
          controller.enqueue(bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize)))
        }
        controller.close()
      },
    })
    const reader = stream.pipeThrough(pageToolsHtmlTransform(loader, late)).getReader()
    const chunks: Uint8Array[] = []
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
    }
    const total = chunks.reduce((sum, item) => sum + item.length, 0)
    const output = new Uint8Array(total)
    let offset = 0
    for (const item of chunks) {
      output.set(item, offset)
      offset += item.length
    }
    return { chunks: chunks.length, output }
  }

  it("preserves partial UTF-8 across empty chunks after the body", async () => {
    const bytes = new TextEncoder().encode("<body></body>🐸")
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, -3))
        controller.enqueue(new Uint8Array())
        controller.enqueue(bytes.subarray(-3))
        controller.close()
      },
    })
    await expect(new Response(stream.pipeThrough(pageToolsHtmlTransform(loaderTag))).text()).resolves.toBe(`<body>${loaderTag}</body>🐸`)
  })

  it("keeps a large streamed attribute intact until the tag closes", async () => {
    const image = `<img src="data:image/png;base64,${"abcd".repeat(131072)}" alt='a > b </body> 🐸'>`
    const html = `<body>${image}<p>After</p></body>`
    const { output } = await transformBytes(new TextEncoder().encode(html), 4096)
    expect(new TextDecoder().decode(output)).toBe(`<body>${image}<p>After</p>${loaderTag}</body>`)
  })

  it("emits at most one output chunk per input chunk on multi-tag HTML instead of per tag", async () => {
    const body = Array.from({ length: 120 }, (_, index) => `<article class="card" data-id="${index}"><h2>Item ${index}</h2><p>Copy <strong>bold</strong> and <a href="/p/${index}">link</a></p></article>`).join("")
    const html = `<!doctype html><html><head><title>Catalog</title></head><body><main>${body}</main></body></html>`
    const bytes = new TextEncoder().encode(html)
    const inputChunks = Math.ceil(bytes.length / 4096)
    const result = await transformBytes(bytes, 4096)
    expect(result.chunks).toBeLessThanOrEqual(inputChunks)
    expect(new TextDecoder().decode(result.output)).toBe(`<!doctype html><html><head><title>Catalog</title></head><body><main>${body}</main>${loaderTag}</body></html>`)
  })

  it("produces byte-for-byte identical output across 1-byte, 7-byte, 64-byte, and full chunks", async () => {
    const fixtures = [
      {
        html: `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="script-src 'nonce-n123' 'strict-dynamic'"><title>Café 🐸</title><style>.a{content:"</style>"}</style></head><body><!-- comment 🐸 --!><svg><![CDATA[</body>]]></svg><div title="a > b" data-x='c > d'>a < b</div><script>const s = "</body>";</script><textarea></body></textarea><template></body></template><p>日本語😀café</p></body></html>`,
        late: (nonce: string | undefined) => `<script nonce="${nonce ?? ""}">1</script>`,
        loader: loaderTag,
      },
      {
        html: `<html><head><meta http-equiv="Content-Security-Policy" content="script-src 'nonce-abc'"></head><body><p>Before 😀</p>${viteHubPageToolsInlineScript("/app", "abc")}<p>After</p></body></html>`,
        late: undefined,
        loader: loaderTag.replace('src="/_vitehub', 'src="/app/_vitehub'),
      },
      {
        html: `<html><body><script data-note=" data-vitehub-page-tools ">1</script><p>quoted attr is not marker</p></body></html>`,
        late: undefined,
        loader: loaderTag,
      },
      {
        html: `<section><p>No body tag 😀</p></section>`,
        late: () => "<!--late-->",
        loader: loaderTag,
      },
      {
        html: `<html><body><p>Body</p></body><!-- trailing 🐸日本語 --></html>`,
        late: () => "<!--late-->",
        loader: loaderTag,
      },
    ]
    for (const fixture of fixtures) {
      const bytes = new TextEncoder().encode(fixture.html)
      const full = await transformBytes(bytes, bytes.length, fixture.loader, fixture.late)
      for (const chunkSize of [64, 7, 1]) {
        const chunked = await transformBytes(bytes, chunkSize, fixture.loader, fixture.late)
        expect(chunked.output).toEqual(full.output)
      }
    }
  })

  it("derives distinct cached bootstrap ETags for distinct upstream ETags and script tags", async () => {
    let upstreamEtag = '"page-a"'
    let nonce = "n-a"
    const app = {
      fetch() {
        return new Response("<html><body>Hi</body></html>", {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "etag": upstreamEtag,
            "cache-control": "public, max-age=60",
            "content-security-policy": `script-src 'nonce-${nonce}'`,
          },
        })
      },
    }
    registerViteHubPageTool(app, comments)
    installViteHubPageTools(app)

    const etagA = (await app.fetch(new Request("http://site.test/", { headers: { accept: "text/html" } }))).headers.get("etag")
    upstreamEtag = '"page-b"'
    const etagB = (await app.fetch(new Request("http://site.test/", { headers: { accept: "text/html" } }))).headers.get("etag")
    nonce = "n-b"
    const etagC = (await app.fetch(new Request("http://site.test/", { headers: { accept: "text/html" } }))).headers.get("etag")
    upstreamEtag = '"page-a"'
    nonce = "n-a"
    const etagA2 = (await app.fetch(new Request("http://site.test/", { headers: { accept: "text/html" } }))).headers.get("etag")

    expect(new Set([etagA, etagB, etagC]).size).toBe(3)
    expect(etagA2).toBe(etagA)
  })

  it("rewrites If-None-Match to upstream via reverse map for non-nonce bootstrap 304s and avoids stale 304 on bad conditions", async () => {
    let upstreamEtag = '"page-v1"'
    let ssrRenders = 0
    let respondWithNonce: string | undefined
    let respondPrivate = false
    const app = {
      fetch(request: Request): Response {
        const inm = request.headers.get("if-none-match")
        if (inm === upstreamEtag) {
          const headers = new Headers({
            "etag": upstreamEtag,
            "cache-control": respondPrivate ? "private, no-store" : "public, max-age=60",
          })
          if (respondWithNonce) headers.set("content-security-policy", `script-src 'nonce-${respondWithNonce}'`)
          return new Response(null, { status: 304, headers })
        }
        ssrRenders++
        const headers = new Headers({
          "content-type": "text/html; charset=utf-8",
          "etag": upstreamEtag,
          "cache-control": respondPrivate ? "private, no-store" : "public, max-age=60",
        })
        if (respondWithNonce) headers.set("content-security-policy", `script-src 'nonce-${respondWithNonce}'`)
        return new Response(`<html><body>Version ${upstreamEtag}</body></html>`, { headers })
      },
    }
    registerViteHubPageTool(app, comments)
    installViteHubPageTools(app)

    const first = await app.fetch(new Request("http://site.test/guide", { headers: { accept: "text/html" } }))
    expect(first.status).toBe(200)
    const derivedV1 = first.headers.get("etag")!
    expect(derivedV1).toMatch(/^W\/"vh-/)
    expect(ssrRenders).toBe(1)

    for (let index = 0; index < 10; index++) {
      const hit = await app.fetch(new Request("http://site.test/guide", {
        headers: { accept: "text/html", "if-none-match": derivedV1 },
      }))
      expect(hit.status).toBe(304)
      expect(hit.headers.get("etag")).toBe(derivedV1)
    }
    expect(ssrRenders).toBe(1)

    upstreamEtag = '"page-v2"'
    const updated = await app.fetch(new Request("http://site.test/guide", {
      headers: { accept: "text/html", "if-none-match": derivedV1 },
    }))
    expect(updated.status).toBe(200)
    expect(await updated.text()).toContain('Version "page-v2"')
    const derivedV2 = updated.headers.get("etag")!
    expect(derivedV2).not.toBe(derivedV1)
    expect(ssrRenders).toBe(2)

    respondWithNonce = "fresh-nonce"
    const withNonce = await app.fetch(new Request("http://site.test/guide", {
      headers: { accept: "text/html", "if-none-match": derivedV2 },
    }))
    expect(withNonce.status).toBe(200)
    expect(await withNonce.text()).toContain('nonce="fresh-nonce"')
    expect(ssrRenders).toBe(3)

    respondWithNonce = undefined
    respondPrivate = true
    const becamePrivate = await app.fetch(new Request("http://site.test/guide", {
      headers: { accept: "text/html", "if-none-match": derivedV2 },
    }))
    expect(becamePrivate.status).toBe(200)
    expect(becamePrivate.headers.has("etag")).toBe(false)
    expect(ssrRenders).toBe(4)

    respondPrivate = false
    installViteHubPageTools(app, { base: "/docs" })
    const changedBase = await app.fetch(new Request("http://site.test/docs/guide", {
      headers: { accept: "text/html", "if-none-match": derivedV2 },
    }))
    expect(changedBase.status).toBe(200)
    expect(changedBase.headers.get("etag")).not.toBe(derivedV2)
    expect(ssrRenders).toBe(5)
  })
})

describe("injectViteHubPageScript ETag derivation and 304 revalidation", () => {
  const scriptTag = (origin: string, nonce?: string) =>
    `<script data-vitehub-hosted-comments${nonce ? ` nonce="${nonce}"` : ""} data-vitehub-page-tools data-src="${origin}"></script>`

  it("keeps the synchronous signature when called without revalidation options", async () => {
    const response = injectViteHubPageScript(
      new Response("<html><body>Hi</body></html>", {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "etag": '"page-v1"',
          "last-modified": "Mon, 02 Nov 2026 12:00:00 GMT",
          "content-length": "28",
          "cache-control": "public, max-age=60",
        },
      }),
      nonce => scriptTag("https://console.example", nonce),
      new Headers({ "content-security-policy": "script-src 'nonce-sync1'" }),
    )
    expect(response).toBeInstanceOf(Response)
    expect(response.headers.get("etag")).toBeNull()
    expect(response.headers.get("last-modified")).toBeNull()
    expect(response.headers.get("content-length")).toBeNull()
    expect(response.headers.get("cache-control")).toBe("public, max-age=60")
    expect(await response.text()).toBe(`<html><body>Hi${scriptTag("https://console.example", "sync1")}</body></html>`)
  })

  it("derives a cached weak ETag and short-circuits 304 without streaming on matching If-None-Match", async () => {
    const cancel = vi.fn()
    const makeResponse = (etag = '"page-v1"', extra: Record<string, string> = {}) =>
      new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("<html><body>Hi</body></html>"))
          controller.close()
        },
        cancel,
      }), {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "etag": etag,
          "last-modified": "Mon, 02 Nov 2026 12:00:00 GMT",
          "content-length": "28",
          "cache-control": "public, max-age=60",
          "vary": "Accept-Encoding",
          ...extra,
        },
      })

    const first = await injectViteHubPageScript(
      makeResponse(),
      nonce => scriptTag("https://console.example", nonce),
      { request: new Request("https://site.test/") },
    )
    const etag = first.headers.get("etag")
    expect(etag).toMatch(/^W\/"vh-[0-9a-f]{64}"$/)
    expect(first.headers.has("content-length")).toBe(false)
    expect(first.headers.has("last-modified")).toBe(false)
    expect(first.headers.get("vary")).toBe("Accept-Encoding")
    expect(await first.text()).toBe(`<html><body>Hi${scriptTag("https://console.example")}</body></html>`)

    const pipeSpy = vi.spyOn(ReadableStream.prototype, "pipeThrough")
    for (const ifNoneMatch of [etag!, etag!.slice(2), `"other,tag", ${etag!}`, `"other", ${etag!.slice(2)}`, "*"]) {
      const hit = await injectViteHubPageScript(
        makeResponse('W/"page-v1"'),
        nonce => scriptTag("https://console.example", nonce),
        { request: new Request("https://site.test/"), ifNoneMatch },
      )
      expect(hit.status).toBe(304)
      expect(hit.body).toBeNull()
      expect(hit.headers.get("etag")).toBe(etag)
      expect(hit.headers.get("cache-control")).toBe("public, max-age=60")
      expect(hit.headers.get("vary")).toBe("Accept-Encoding")
    }
    expect(pipeSpy).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalledTimes(5)

    const changedOrigin = await injectViteHubPageScript(
      makeResponse(),
      nonce => scriptTag("https://other-console.example", nonce),
      { request: new Request("https://site.test/"), ifNoneMatch: etag },
    )
    expect(changedOrigin.status).toBe(200)
    expect(changedOrigin.headers.get("etag")).not.toBe(etag)

    const changedUpstream = await injectViteHubPageScript(
      makeResponse('"page-v2"'),
      nonce => scriptTag("https://console.example", nonce),
      { request: new Request("https://site.test/"), ifNoneMatch: etag },
    )
    expect(changedUpstream.status).toBe(200)
    expect(changedUpstream.headers.get("etag")).not.toBe(etag)

    const changedNonce = await injectViteHubPageScript(
      makeResponse(),
      nonce => scriptTag("https://console.example", nonce),
      { request: new Request("https://site.test/"), ifNoneMatch: etag, policyHeaders: new Headers({ "content-security-policy": "script-src 'nonce-n2'" }) },
    )
    expect(changedNonce.status).toBe(200)
    expect(changedNonce.headers.get("etag")).not.toBe(etag)
  })

  it("handles HEAD requests with or without an upstream body stream", async () => {
    const cancel = vi.fn()
    const pipeSpy = vi.spyOn(ReadableStream.prototype, "pipeThrough")
    const headNull = await injectViteHubPageScript(
      new Response(null, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "etag": '"page-v1"',
          "content-length": "102400",
          "cache-control": "public, max-age=60",
          "vary": "Accept-Encoding",
        },
      }),
      nonce => scriptTag("https://console.example", nonce),
      { request: new Request("https://site.test/", { method: "HEAD" }) },
    )
    const etag = headNull.headers.get("etag")
    expect(headNull.status).toBe(200)
    expect(headNull.body).toBeNull()
    expect(etag).toMatch(/^W\/"vh-/)
    expect(headNull.headers.has("content-length")).toBe(false)
    expect(headNull.headers.get("vary")).toBe("Accept-Encoding")

    const head304 = await injectViteHubPageScript(
      new Response(new ReadableStream({ cancel }), {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "etag": '"page-v1"',
          "cache-control": "public, max-age=60",
        },
      }),
      nonce => scriptTag("https://console.example", nonce),
      { request: new Request("https://site.test/", { method: "HEAD" }), ifNoneMatch: etag },
    )
    expect(head304.status).toBe(304)
    expect(head304.body).toBeNull()
    expect(head304.headers.get("etag")).toBe(etag)
    expect(cancel).toHaveBeenCalledOnce()
    expect(pipeSpy).not.toHaveBeenCalled()
  })

  it("skips ETag derivation and 304 for uncacheable, credentialed, missing-ETag, or unsafe requests", async () => {
    const cases: Array<{ request: Request, headers: Record<string, string> }> = [
      { request: new Request("https://site.test/"), headers: { "etag": '"v1"', "set-cookie": "sid=1" } },
      { request: new Request("https://site.test/"), headers: { "etag": '"v1"', "cache-control": "private, max-age=60" } },
      { request: new Request("https://site.test/"), headers: { "etag": '"v1"', "cache-control": "no-store" } },
      { request: new Request("https://site.test/", { headers: { cookie: "a=1" } }), headers: { etag: '"v1"' } },
      { request: new Request("https://site.test/", { headers: { authorization: "Bearer x" } }), headers: { etag: '"v1"' } },
      { request: new Request("https://site.test/"), headers: {} },
      { request: new Request("https://site.test/"), headers: { etag: "malformed-etag" } },
      { request: new Request("https://site.test/", { method: "POST" }), headers: { etag: '"v1"' } },
    ]
    for (const { request, headers } of cases) {
      const result = await injectViteHubPageScript(
        new Response("<body>Hi</body>", { headers: { "content-type": "text/html; charset=utf-8", ...headers } }),
        nonce => scriptTag("https://console.example", nonce),
        { request, ifNoneMatch: "*" },
      )
      expect(result.status).toBe(200)
      expect(result.headers.has("etag")).toBe(false)
      expect(await result.text()).toContain("data-vitehub-hosted-comments")
    }
  })

  it("restores Fetch and Node conditions for outer middleware", () => {
    const headers = { host: "site.test", "if-none-match": '"page"', "if-modified-since": "Mon, 02 Nov 2026 12:00:00 GMT" }
    const original = { ...headers }
    const request = new NodeRequest({ req: { method: "GET", url: "/", headers, rawHeaders: Object.entries(headers).flat() } as unknown as IncomingMessage })
    const prepared = stripViteHubPageConditions(request)
    expect(prepared.request).toBe(request)
    expect(headers).toEqual({ host: "site.test" })
    prepared.restore()
    expect(headers).toEqual(original)
    expect(request.headers.get("if-none-match")).toBe(original["if-none-match"])
    expect(request.headers.get("if-modified-since")).toBe(original["if-modified-since"])
  })

  it("strips conditional headers via stripViteHubPageConditions on mutable and immutable requests", () => {
    const mutable = new Request("https://site.test/", { headers: { "if-none-match": '"v1"', "if-modified-since": "Mon, 02 Nov 2026 12:00:00 GMT" } })
    const strippedMutable = stripViteHubPageConditions(mutable)
    expect(strippedMutable.ifNoneMatch).toBe('"v1"')
    expect(strippedMutable.request).toBe(mutable)
    expect(mutable.headers.has("if-none-match")).toBe(false)
    expect(mutable.headers.has("if-modified-since")).toBe(false)

    const immutable = new Request("https://site.test/", { headers: { "if-none-match": 'W/"v2"', "if-modified-since": "Mon, 02 Nov 2026 12:00:00 GMT" } })
    vi.spyOn(immutable.headers, "delete").mockImplementation(() => {
      throw new TypeError("immutable")
    })
    const strippedImmutable = stripViteHubPageConditions(immutable)
    expect(strippedImmutable.ifNoneMatch).toBe('W/"v2"')
    expect(strippedImmutable.request).not.toBe(immutable)
    expect(strippedImmutable.request.headers.has("if-none-match")).toBe(false)
    expect(strippedImmutable.request.headers.has("if-modified-since")).toBe(false)
  })
})
