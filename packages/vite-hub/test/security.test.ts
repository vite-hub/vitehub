import { H3, readBody, readFormData } from "h3"
import { describe, expect, it } from "vitest"

import { addSecurityHeaders, installSecurity } from "../src/_internal/runtime/security.ts"
import { renderRequestPolicyNitroPlugin } from "../src/request-policy-vite.ts"
import { addSecurityHeadersToHeadersFile, addSecurityHeadersToVercelConfig, parseByteSize, resolveSecurityHeaders, resolveSecurityPolicy } from "../src/security-vite.ts"

const defaults = resolveSecurityHeaders(true)
const built = [...defaults, ["Built-With", "ViteHub"]]

function streamed(text: string, chunk = 4): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text)
  let offset = 0
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.byteLength) return controller.close()
      controller.enqueue(bytes.slice(offset, offset += chunk))
    },
  })
}

describe("security.headers", () => {
  it("resolves the default set, changes, adds, and removes headers", () => {
    expect(defaults).toEqual([
      ["Strict-Transport-Security", "max-age=31536000"],
      ["X-Content-Type-Options", "nosniff"],
      ["Referrer-Policy", "strict-origin-when-cross-origin"],
    ])
    const custom = resolveSecurityHeaders({ "strict-transport-security": "max-age=63072000; includeSubDomains", "Referrer-Policy": false, "X-Frame-Options": "SAMEORIGIN" })
    expect(custom).toEqual([
      ["strict-transport-security", "max-age=63072000; includeSubDomains"],
      ["X-Content-Type-Options", "nosniff"],
      ["X-Frame-Options", "SAMEORIGIN"],
    ])
    expect(resolveSecurityHeaders(false)).toEqual([])
  })

  it("sends the defaults in built output only, until the app sets headers", () => {
    expect(resolveSecurityPolicy(undefined)).toEqual({ headers: built, devHeaders: [] })
    expect(resolveSecurityPolicy({ maxBodySize: 1024 })).toEqual({ headers: built, devHeaders: [], maxBodySize: 1024 })
    expect(resolveSecurityPolicy({ headers: true })).toEqual({ headers: built, devHeaders: defaults.slice(1) })
    expect(resolveSecurityPolicy({ headers: { "X-Robots-Tag": "noindex" } })?.devHeaders.map(([name]) => name)).toEqual(["X-Content-Type-Options", "Referrer-Policy", "X-Robots-Tag"])
    expect(resolveSecurityPolicy({ headers: false })?.headers).toEqual([["Built-With", "ViteHub"]])
    expect(resolveSecurityPolicy({ headers: false }, false)).toBeUndefined()
    expect(resolveSecurityPolicy({ headers: false, maxBodySize: 1024 }, false)).toEqual({ headers: [], devHeaders: [], maxBodySize: 1024 })
  })

  it("respects an explicit Built-With value or removal with any letter case", () => {
    expect(resolveSecurityPolicy({ headers: { "built-with": "Example" } })?.headers).toEqual([...defaults, ["built-with", "Example"]])
    expect(resolveSecurityPolicy({ headers: { "Built-WITH": false } })?.headers).toEqual(defaults)
  })

  it("refuses a header that a response cannot hold", () => {
    expect(() => resolveSecurityHeaders({ "X-Robots-Tag": "noindex\r\nSet-Cookie: a=1" })).toThrow(expect.objectContaining({ name: "VITE_HUB_SECURITY_HEADER_INVALID" }))
    expect(() => resolveSecurityHeaders({ "Bad Name": "1" })).toThrow(expect.objectContaining({ name: "VITE_HUB_SECURITY_HEADER_INVALID" }))
    expect(() => resolveSecurityHeaders({ "X-Robots-Tag": "no\u0001index" })).toThrow(expect.objectContaining({ name: "VITE_HUB_SECURITY_HEADER_INVALID" }))
  })

  it("keeps the value that a response sends", () => {
    expect(resolveSecurityHeaders({ "X-Robots-Tag": " noindex\n" }).at(-1)).toEqual(["X-Robots-Tag", "noindex"])
  })

  it("adds only the headers that a response does not set itself", () => {
    const own = addSecurityHeaders(new Response("ok", { headers: { "x-frame-options": "DENY" } }), defaults)
    expect(own.headers.get("x-frame-options")).toBe("DENY")
    expect(own.headers.get("x-content-type-options")).toBe("nosniff")
  })

  it("copies a response with immutable headers and leaves a WebSocket upgrade alone", async () => {
    const redirect = addSecurityHeaders(Response.redirect("https://app.test/next", 302), defaults)
    expect(redirect.status).toBe(302)
    expect(redirect.headers.get("location")).toBe("https://app.test/next")
    expect(redirect.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin")
    expect(redirect.headers.get("strict-transport-security")).toBe("max-age=31536000")
    expect(redirect.headers.get("x-content-type-options")).toBe("nosniff")
    const unchanged = addSecurityHeaders(new Response("ok", { headers: Object.fromEntries(defaults) }), defaults)
    expect(unchanged.headers.get("x-content-type-options")).toBe("nosniff")
    const upgrade = { status: 101, headers: new Headers() } as Response
    expect(addSecurityHeaders(upgrade, defaults)).toBe(upgrade)
  })
})

describe("security.maxBodySize", () => {
  it("reads bytes and sizes", () => {
    expect(parseByteSize(2048)).toBe(2048)
    expect(parseByteSize("1mb")).toBe(1024 * 1024)
    expect(parseByteSize("500KB")).toBe(500 * 1024)
    expect(parseByteSize("1.5 kb")).toBe(1536)
    for (const value of [0, -1, 1.5, "1 megabyte", "", "mb", Number.POSITIVE_INFINITY]) {
      expect(() => parseByteSize(value)).toThrow(expect.objectContaining({ name: "VITE_HUB_SECURITY_MAX_BODY_SIZE_INVALID" }))
    }
  })

  function app() {
    const h3 = new H3().post("/notes", async event => ({ body: await readBody(event) }))
    const nitroApp = { fetch: (request: Request) => h3.fetch(request) }
    installSecurity(nitroApp, { headers: defaults, maxBodySize: 16 })
    return nitroApp.fetch
  }

  it("answers 413 with the catalog code before the route runs when Content-Length is over the limit", async () => {
    const response = await app()(new Request("http://app.test/notes", { method: "POST", headers: { "content-length": "35" }, body: JSON.stringify({ text: "far too long for the limit" }) }))
    expect(response.status).toBe(413)
    expect(response.headers.get("x-content-type-options")).toBe("nosniff")
    expect(await response.json()).toMatchObject({ status: 413, data: { code: "VITE_HUB_REQUEST_BODY_TOO_LARGE", docs: expect.stringContaining("https://vitehub.dev/") } })
  })

  it("counts a body without Content-Length while the route reads it", async () => {
    const fetch = app()
    const small = await fetch(new Request("http://app.test/notes", { method: "POST", body: streamed("{\"a\":1}"), duplex: "half" } as RequestInit))
    expect(await small.json()).toEqual({ body: { a: 1 } })
    const large = await fetch(new Request("http://app.test/notes", { method: "POST", body: streamed("{\"text\":\"far too long for the limit\"}"), duplex: "half" } as RequestInit))
    expect(large.status).toBe(413)
    expect(large.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin")
    expect(await large.json()).toMatchObject({ data: { code: "VITE_HUB_REQUEST_BODY_TOO_LARGE" } })
  })
})

describe("security.maxBodySize on a fetch host", () => {
  function app() {
    const h3 = new H3()
      .post("/upload", async (event) => {
        const form = await readFormData(event)
        const file = form.get("file")
        return { title: form.get("title"), file: file instanceof File ? [file.name, file.type, await file.text()] : null }
      })
    const nitroApp = { fetch: (request: Request) => h3.fetch(request) }
    installSecurity(nitroApp, { headers: [], maxBodySize: 1024 })
    return nitroApp.fetch
  }

  function form() {
    const body = new FormData()
    body.set("title", "Ferry timetable")
    body.set("file", new File(["08:15 Oslo"], "times.txt", { type: "text/plain" }))
    return body
  }

  it("keeps the multipart Content-Type, so a route reads a form under the limit", async () => {
    const response = await app()(new Request("http://app.test/upload", { method: "POST", body: form() }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ title: "Ferry timetable", file: ["times.txt", "text/plain", "08:15 Oslo"] })
  })

  it("rejects, and does not throw, when the body was already read", async () => {
    const nitroApp = {
      fetch: async (request: Request) => {
        await request.text()
        const read = request.formData()
        return Response.json({ rejected: await read.then(() => false, () => true) })
      },
    }
    installSecurity(nitroApp, { headers: [], maxBodySize: 1024 })
    const response = await nitroApp.fetch(new Request("http://app.test/upload", { method: "POST", body: form() }))
    expect(await response.json()).toEqual({ rejected: true })
  })

  it("keeps the Content-Type on blob() and on a clone", async () => {
    const nitroApp = {
      fetch: async (request: Request) => Response.json({ clone: (await request.clone().formData()).get("title"), type: (await request.blob()).type }),
    }
    installSecurity(nitroApp, { headers: [], maxBodySize: 1024 })
    const response = await nitroApp.fetch(new Request("http://app.test/upload", { method: "POST", body: form() }))
    expect(await response.json()).toEqual({ clone: "Ferry timetable", type: expect.stringMatching(/^multipart\/form-data;\s*boundary=/) })
  })

  it("still answers 413 for a form over the limit", async () => {
    const big = new FormData()
    big.set("file", new File(["x".repeat(2048)], "big.txt"))
    const serialized = new Response(big)
    const bytes = await serialized.text()
    const headers = { "content-type": serialized.headers.get("content-type") ?? "" }
    const response = await app()(new Request("http://app.test/upload", { method: "POST", headers, body: streamed(bytes, 256), duplex: "half" } as RequestInit))
    expect(response.status).toBe(413)
    expect(await response.json()).toMatchObject({ data: { code: "VITE_HUB_REQUEST_BODY_TOO_LARGE" } })
  })
})

describe("generated output", () => {
  it("renders the security plugin after the request policy, without HSTS in development", () => {
    const code = renderRequestPolicyNitroPlugin({ trustProxy: false, sameOriginWrites: { exclude: [] } }, resolveSecurityPolicy({ headers: true, maxBodySize: 1024 }))
    expect(code.indexOf("installRequestPolicy(nitroApp")).toBeLessThan(code.indexOf("installSecurity(nitroApp"))
    expect(code).toContain("maxBodySize: 1024")
    const dev = /import\.meta\.dev \? (\[.*?\]) :/.exec(code)![1]!
    expect(dev).not.toContain("Strict-Transport-Security")
    expect(dev).toContain("X-Content-Type-Options")
    expect(renderRequestPolicyNitroPlugin({ trustProxy: false, sameOriginWrites: false }, resolveSecurityPolicy({}))).toContain(`installRequestPolicy(nitroApp, { ...{"trustProxy":false,"sameOriginWrites":false}, publicOrigin: !import.meta.dev })`)
  })

  it("installs nothing in development with only the default headers", () => {
    const code = renderRequestPolicyNitroPlugin({ trustProxy: false, sameOriginWrites: false }, resolveSecurityPolicy(undefined))
    expect(code).toContain(`  if (!import.meta.dev) installSecurity(nitroApp, { headers: ${JSON.stringify(built)} })`)
  })

  it("adds a base rule to _headers without the headers that the file already sets", () => {
    const file = "/embed/*\n  Referrer-Policy: no-referrer\n"
    expect(addSecurityHeadersToHeadersFile(file, defaults, "/docs/")).toBe([
      "/embed/*",
      "  Referrer-Policy: no-referrer",
      "/docs/*",
      "  Strict-Transport-Security: max-age=31536000",
      "  X-Content-Type-Options: nosniff",
      "",
    ].join("\n"))
    expect(addSecurityHeadersToHeadersFile("", [["X-Robots-Tag", "noindex"]], "/")).toBe("/*\n  X-Robots-Tag: noindex\n")
  })

  it("does not re-add a header explicitly removed by a Cloudflare rule", () => {
    const file = "/legacy/*\r\n\t! x-CoNtEnT-tYpE-OpTiOnS\r\n"
    expect(addSecurityHeadersToHeadersFile(file, defaults, "/")).toBe([
      file.trimEnd(),
      "/*",
      "  Strict-Transport-Security: max-age=31536000",
      "  Referrer-Policy: strict-origin-when-cross-origin",
      "",
    ].join("\n"))
  })

  it("adds the headers to static files in the Vercel hit phase", () => {
    const config = { routes: [{ src: "/(.*)", headers: { "Referrer-Policy": "no-referrer" }, continue: true }, { handle: "filesystem" }, { src: "/(.*)", dest: "/__server" }] }
    const routes = addSecurityHeadersToVercelConfig(config, defaults).routes!
    expect(routes.slice(3)).toEqual([
      { handle: "hit" },
      { src: "/(.*)", continue: true, headers: Object.fromEntries(defaults.filter(([name]) => name !== "Referrer-Policy")) },
    ])
  })
})
