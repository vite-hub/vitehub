import { readFile } from "node:fs/promises"
import { request as httpRequest, type IncomingMessage } from "node:http"
import { join } from "node:path"
import { json } from "node:stream/consumers"

import { createBuilder } from "vite"
import { describe, expect, it } from "vitest"

import { vitehub } from "../src/index.ts"
import viteHubNuxt from "../src/nuxt.ts"
import { createNuxt } from "./support/nuxt-nitro-build.ts"
import { startBuiltServer } from "./content-preview-fixture.ts"
import { createProject } from "./support/content-cms.ts"

import type { ViteHubOptions } from "../src/index.ts"
import { tempNuxtFixture } from "./support/slice-b/temp-dir.ts"

const routes = {
  "server/routes/__vitehub_fixture_ready.ts": "export default () => 'ok'\n",
  "server/routes/api/page.ts": "export default () => ({ ok: true })\n",
  "server/routes/embed.ts": "export default () => new Response('embed', { headers: { 'x-frame-options': 'DENY', 'built-with': 'Example', 'x-powered-by': 'Nuxt' } })\n",
  "server/routes/api/notes.post.ts": "import { defineHandler, readBody } from 'h3'\nexport default defineHandler(async event => ({ size: String(await readBody(event, { type: 'text' })).length }))\n",
  "public/robots.txt": "User-agent: *\n",
}

const nodeRoutes = {
  "server/routes/native.ts": `import { defineHandler, fromNodeHandler } from 'h3'
const handler = fromNodeHandler(async (req, res) => {
  let size = 0
  for await (const chunk of req) size += chunk.length
  if (req.url === '/native?own') res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({ method: req.method, size }))
})
export default defineHandler(event => handler(event))
`,
  "server/routes/connect.ts": `import { defineHandler, fromNodeHandler } from 'h3'
const middleware = fromNodeHandler((req, res, next) => {
  res.setHeader('x-connect', '1')
  if (req.url === '/connect?own') res.setHeader('Referrer-Policy', 'no-referrer')
  next()
})
export default defineHandler(async (event) => {
  await middleware(event)
  return { ok: true }
})
`,
  "server/routes/request.ts": `import { defineHandler, fromNodeHandler } from 'h3'
const handler = fromNodeHandler(async (req, res) => {
  let size = 0
  for await (const chunk of req) size += chunk.length
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({ size, same: res.req === req, labels: req.headersDistinct['x-label'] ?? null }))
})
export default defineHandler(event => handler(event))
`,
}

function postWithTwoLabels(port: number, path: string, body: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const headers = ["host", `127.0.0.1:${port}`, "content-length", String(body.length), "x-label", "a", "x-label", "b"]
    const req = httpRequest({ host: "127.0.0.1", port, path, method: "POST", headers }, (res) => {
      let text = ""
      res.on("data", chunk => text += chunk)
      res.on("end", () => {
        try {
          resolve(JSON.parse(text))
        }
        catch {
          reject(new Error(`${res.statusCode}: ${text}`))
        }
      })
    })
    req.on("error", reject)
    req.end(body)
  })
}

async function build(options: ViteHubOptions, files: Record<string, string> = {}, nitro: Record<string, unknown> = {}): Promise<string> {
  const root = await createProject({ "package.json": JSON.stringify({ name: "security-build", private: true, type: "module" }), ...routes, ...files })
  const { nitro: nitroPlugin } = (await import("nitro/vite" as string)) as { nitro: () => unknown }
  const builder = await createBuilder({ cacheDir: `${root}.vite-cache`, logLevel: "silent", plugins: [vitehub(options), nitroPlugin()], root, nitro } as never)
  await builder.buildApp()
  return root
}

function postOversizedStream(port: number, path: string): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ agent: false, host: "127.0.0.1", port, path, method: "POST" }, resolve)
    req.on("error", reject)
    req.cork()
    for (let i = 0; i < 16; i++) req.write("a".repeat(256))
    req.end()
  })
}

function chunks(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text)
  let offset = 0
  return new ReadableStream({ pull: controller => offset >= bytes.byteLength ? controller.close() : controller.enqueue(bytes.slice(offset, offset += 256)) })
}

describe("security in a built Node server", () => {
  it("adds the headers to routes, errors, and static files, and caps request bodies", async () => {
    const root = await build({ host: "node", poweredBy: false, sameOriginWrites: true, security: { headers: { "X-Frame-Options": "SAMEORIGIN", "X-Robots-Tag": "noindex" }, maxBodySize: "1kb" } })
    const server = await startBuiltServer(root, {}, { port: 0 })
    try {
      const page = await server.fetch("/api/page")
      expect(Object.fromEntries([...page.headers].filter(([name]) => name !== "content-type" && name !== "content-length" && name !== "date" && name !== "connection" && name !== "keep-alive"))).toEqual({
        "referrer-policy": "strict-origin-when-cross-origin",
        "strict-transport-security": "max-age=31536000",
        "x-content-type-options": "nosniff",
        "x-frame-options": "SAMEORIGIN",
        "x-robots-tag": "noindex",
      })
      expect((await server.fetch("/embed")).headers.get("x-frame-options")).toBe("DENY")
      expect((await server.fetch("/robots.txt")).headers.get("x-content-type-options")).toBe("nosniff")
      expect((await server.fetch("/missing")).headers.get("x-frame-options")).toBe("SAMEORIGIN")

      const small = await server.fetch("/api/notes", { method: "POST", body: "a".repeat(1024) })
      expect(await small.json()).toEqual({ size: 1024 })
      const large = await server.fetch("/api/notes", { method: "POST", headers: { connection: "close" }, body: "a".repeat(1025) })
      expect(large.status).toBe(413)
      expect(large.headers.get("x-content-type-options")).toBe("nosniff")
      expect(await large.json()).toMatchObject({ data: { code: "VITE_HUB_REQUEST_BODY_TOO_LARGE" } })
      const streamed = await postOversizedStream(server.port, "/api/notes")
      expect(streamed.statusCode).toBe(413)
      expect(await json(streamed)).toMatchObject({ data: { code: "VITE_HUB_REQUEST_BODY_TOO_LARGE" } })

      const foreign = await server.fetch("/api/notes", { method: "POST", body: "a", headers: { cookie: "session=1", origin: "https://evil.test" } })
      expect(foreign.status).toBe(403)
      expect(foreign.headers.get("x-robots-tag")).toBe("noindex")
    }
    finally {
      await server.close()
    }
  }, 180_000)

  it("sends the default headers and no body limit when security is unset", async () => {
    const root = await build({ host: "node" })
    const server = await startBuiltServer(root, {}, { port: 0 })
    try {
      const page = await server.fetch("/api/page")
      expect(page.headers.get("built-with")).toBe("ViteHub")
      expect((await server.fetch("/robots.txt")).headers.get("built-with")).toBe("ViteHub")
      const embed = await server.fetch("/embed")
      expect(embed.headers.get("built-with")).toBe("Example")
      expect(embed.headers.get("x-powered-by")).toBe("Nuxt")
      expect(page.headers.get("strict-transport-security")).toBe("max-age=31536000")
      expect(page.headers.get("x-content-type-options")).toBe("nosniff")
      expect(page.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin")
      expect(page.headers.has("x-frame-options")).toBe(false)
      expect(page.headers.has("permissions-policy")).toBe(false)
      expect(embed.headers.get("x-frame-options")).toBe("DENY")
      expect((await server.fetch("/api/notes", { method: "POST", body: "a".repeat(4096) })).status).toBe(200)
    }
    finally {
      await server.close()
    }
  }, 180_000)

  it("runs H3 Node handlers with the default headers", async () => {
    const root = await build({ host: "node" }, nodeRoutes)
    const server = await startBuiltServer(root, {}, { port: 0 })
    try {
      const read = await server.fetch("/native")
      expect(read.status).toBe(200)
      expect(read.headers.get("x-content-type-options")).toBe("nosniff")
      expect(await read.json()).toEqual({ method: "GET", size: 0 })
      const write = await server.fetch("/native", { method: "POST", body: "a".repeat(4096) })
      expect(await write.json()).toEqual({ method: "POST", size: 4096 })
      const connect = await server.fetch("/connect")
      expect(connect.status).toBe(200)
      expect(connect.headers.get("x-connect")).toBe("1")
      expect(connect.headers.get("x-content-type-options")).toBe("nosniff")
      expect(await connect.json()).toEqual({ ok: true })
    }
    finally {
      await server.close()
    }
  }, 180_000)

  it("runs H3 Node handlers with the body limit and keeps their own headers", async () => {
    const root = await build({ host: "node", security: { headers: { "X-Frame-Options": "SAMEORIGIN" }, maxBodySize: "1kb" } }, nodeRoutes)
    const server = await startBuiltServer(root, {}, { port: 0 })
    try {
      expect((await server.fetch("/native")).headers.get("x-frame-options")).toBe("SAMEORIGIN")
      expect((await server.fetch("/native?own")).headers.get("x-frame-options")).toBe("DENY")
      const small = await server.fetch("/native", { method: "POST", body: chunks("a".repeat(1024)), duplex: "half" } as RequestInit)
      expect(await small.json()).toEqual({ method: "POST", size: 1024 })
      const large = await server.fetch("/native", { method: "POST", headers: { connection: "close" }, body: "a".repeat(1025) })
      expect(large.status).toBe(413)
      const streamed = await postOversizedStream(server.port, "/native")
      expect(streamed.statusCode).toBe(413)
      expect(streamed.headers["x-frame-options"]).toBe("SAMEORIGIN")
      expect(await json(streamed)).toMatchObject({ data: { code: "VITE_HUB_REQUEST_BODY_TOO_LARGE" } })
    }
    finally {
      await server.close()
    }
  }, 180_000)

  it.each([undefined, "1kb"] as const)("keeps a header that Node middleware sets before next() (maxBodySize: %s)", async (maxBodySize) => {
    const root = await build({ host: "node", security: { maxBodySize } }, nodeRoutes)
    const server = await startBuiltServer(root, {}, { port: 0 })
    try {
      expect((await server.fetch("/connect")).headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin")
      expect((await server.fetch("/connect?own")).headers.get("referrer-policy")).toBe("no-referrer")
    }
    finally {
      await server.close()
    }
  }, 180_000)

  it("sends a configured header value that Node accepts", async () => {
    const root = await build({ host: "node", security: { headers: { "X-Robots-Tag": "noindex\n" } } }, nodeRoutes)
    const server = await startBuiltServer(root, {}, { port: 0 })
    try {
      const read = await server.fetch("/native")
      expect(read.status).toBe(200)
      expect(read.headers.get("x-robots-tag")).toBe("noindex")
    }
    finally {
      await server.close()
    }
  }, 180_000)

  it.each([undefined, "1kb"] as const)("gives Node handlers one request with its header metadata (maxBodySize: %s)", async (maxBodySize) => {
    const root = await build({ host: "node", security: { maxBodySize } }, nodeRoutes)
    const server = await startBuiltServer(root, {}, { port: 0 })
    try {
      expect(await postWithTwoLabels(server.port, "/request", "abcd")).toEqual({ size: 4, same: true, labels: ["a", "b"] })
    }
    finally {
      await server.close()
    }
  }, 180_000)

  it("keeps the attribution without security headers", async () => {
    const root = await build({ host: "node", security: { headers: false } })
    const server = await startBuiltServer(root, {}, { port: 0 })
    try {
      const page = await server.fetch("/api/page")
      expect(page.headers.get("built-with")).toBe("ViteHub")
      expect(page.headers.has("strict-transport-security")).toBe(false)
      expect(page.headers.has("x-content-type-options")).toBe(false)
    }
    finally {
      await server.close()
    }
  }, 180_000)
})

it.each([true, false])("passes poweredBy: %s to the Nuxt production policy", async (poweredBy) => {
  const { app } = await tempNuxtFixture()
  const { nitroConfig, nuxt } = createNuxt(app, false)
  await viteHubNuxt({ host: "node", poweredBy }, nuxt)
  await nitroConfig()
  const policy = await readFile(join(app, ".vitehub/nitro/request-policy.mjs"), "utf8")
  expect(policy.includes('"Built-With","ViteHub"')).toBe(poweredBy)
  expect(policy).toContain("Strict-Transport-Security")
})

describe("security headers for static files on hosts that serve them without the server", () => {
  it("adds the default rule to the Cloudflare _headers file, after the route rules", async () => {
    const root = await build({ host: "cloudflare" }, {}, { routeRules: { "/embed/**": { headers: { "Referrer-Policy": "no-referrer" } } } })
    expect(await readFile(join(root, ".output/public/_headers"), "utf8")).toBe([
      "/embed/*",
      "  Referrer-Policy: no-referrer",
      "/*",
      "  Strict-Transport-Security: max-age=31536000",
      "  X-Content-Type-Options: nosniff",
      "  Built-With: ViteHub",
      "",
    ].join("\n"))
  }, 180_000)

  it("omits the attribution on Netlify when poweredBy is false", async () => {
    const root = await build({ host: "netlify", poweredBy: false })
    const headers = await readFile(join(root, "dist/_headers"), "utf8")
    expect(headers).toContain("X-Content-Type-Options: nosniff")
    expect(headers).not.toContain("Built-With")
  }, 180_000)

  it("adds a hit-phase route to the Vercel Build Output config", async () => {
    const root = await build({ host: "vercel", security: { headers: { "Permissions-Policy": "camera=()", "Referrer-Policy": false } } })
    const config = JSON.parse(await readFile(join(root, ".vercel/output/config.json"), "utf8")) as { routes: Array<Record<string, unknown>> }
    const hit = config.routes.findIndex(route => route.handle === "hit")
    expect(hit).toBeGreaterThan(config.routes.findIndex(route => route.handle === "filesystem"))
    expect(config.routes[hit + 1]).toEqual({
      src: "/(.*)",
      continue: true,
      headers: {
        "Strict-Transport-Security": "max-age=31536000",
        "X-Content-Type-Options": "nosniff",
        "Permissions-Policy": "camera=()",
        "Built-With": "ViteHub",
      },
    })
  }, 180_000)
})
