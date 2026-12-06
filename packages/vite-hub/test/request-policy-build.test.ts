import { readdir } from "node:fs/promises"
import { request } from "node:http"
import { join } from "node:path"

import { Miniflare } from "miniflare"
import { createBuilder } from "vite"
import { describe, expect, it } from "vitest"

import { vitehub } from "../src/index.ts"
import { startBuiltServer } from "./content-preview-fixture.ts"
import { createProject } from "./support/content-cms.ts"

const echo = "import { defineHandler, getRequestIP } from 'h3'\nexport default defineHandler(event => ({ url: event.url.href, req: event.req.url, ip: getRequestIP(event) }))\n"

async function sendToHost(port: number, path: string, headers: Record<string, string>, method = "GET") {
  const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
    request({ hostname: "127.0.0.1", port, path, method, headers }, resolve).on("error", reject).end()
  })
  let body = ""
  for await (const chunk of response.setEncoding("utf8")) body += chunk
  return { status: response.statusCode, location: response.headers.location, body }
}

describe("trustProxy and sameOriginWrites in a built Node server", () => {
  it("serves https URLs behind a proxy and refuses cross-origin writes with cookies", async () => {
    const root = await createProject({
      "package.json": JSON.stringify({ name: "request-policy-build", private: true, type: "module" }),
      "server/routes/__vitehub_fixture_ready.ts": "export default () => 'ok'\n",
      "server/plugins/async.ts": "export default async () => { await Promise.resolve() }\n",
      "server/routes/api/url.ts": echo,
      "server/routes/api/notes.post.ts": echo,
      "server/routes/hooks/inbox.post.ts": echo,
      "server/middleware/writes.ts": "import { defineHandler, HTTPError } from 'h3'\nexport default defineHandler((event) => {\n  if (event.req.headers.get('x-reached') === 'fail') throw new HTTPError({ status: 500 })\n})\n",
    })
    const { nitro } = (await import("nitro/vite" as string)) as { nitro: () => unknown }
    const app = [vitehub({ host: "node", console: true, trustProxy: true, sameOriginWrites: { exclude: ["/hooks"] } }), nitro()]
    const builder = await createBuilder({ cacheDir: `${root}.vite-cache`, logLevel: "silent", plugins: app, root, nitro: { plugins: [`${root}/server/plugins/async.ts`] } } as never)
    await builder.buildApp()

    const server = await startBuiltServer(root, {})
    const base = `127.0.0.1:${server.port}`
    try {
      const proxied = await (await server.fetch("/api/url", { headers: { "x-forwarded-proto": "https" } })).json()
      expect(proxied).toMatchObject({ url: `https://${base}/api/url`, req: `https://${base}/api/url` })
      expect(await (await server.fetch("/api/url")).json()).toMatchObject({ url: `http://${base}/api/url` })
      expect(await (await server.fetch("/api/url", { headers: { "x-forwarded-for": "203.0.113.9, 198.51.100.7" } })).json()).toMatchObject({ ip: "198.51.100.7" })

      const write = (path: string, headers: Record<string, string>) => server.fetch(path, { method: "POST", headers: { "x-reached": "fail", ...headers } })
      const foreign = await write("/api/notes", { cookie: "session=1", origin: "https://evil.test", "sec-fetch-site": "cross-site" })
      expect(foreign.status).toBe(403)
      expect(await foreign.json()).toMatchObject({ error: { code: "VITEHUB_CROSS_ORIGIN_WRITE" } })
      expect((await write("/api/notes", { cookie: "session=1", "sec-fetch-site": "same-site" })).status).toBe(403)
      expect((await write("/hooks/inbox", { cookie: "session=1", origin: "https://evil.test" })).status).toBe(500)

      const own = await server.fetch("/api/notes", { method: "POST", headers: { cookie: "session=1", origin: `https://${base}`, "x-forwarded-proto": "https", "sec-fetch-site": "same-origin" } })
      expect(own.status).toBe(200)
      expect(await own.json()).toMatchObject({ url: `https://${base}/api/notes` })
      expect((await server.fetch("/api/notes", { method: "POST", headers: { authorization: "Bearer t", origin: "https://evil.test" } })).status).toBe(200)
    }
    finally {
      await server.close()
    }

    const origin = "https://shop.example.com"
    const publicServer = await startBuiltServer(root, { VITEHUB_PUBLIC_URL: origin })
    try {
      const headers = { host: "upstream.example.com", cookie: "session=1", "sec-fetch-site": "same-origin" }
      const own = await sendToHost(publicServer.port, "/api/notes?draft=1", { ...headers, origin, "x-forwarded-host": "upstream.example.com" }, "POST")
      expect(own.status).toBe(200)
      expect(JSON.parse(own.body)).toMatchObject({ url: `${origin}/api/notes?draft=1`, req: "http://upstream.example.com/api/notes?draft=1" })
      const foreign = await sendToHost(publicServer.port, "/api/notes", { ...headers, origin: "https://other.example.com", "x-forwarded-host": "other.example.com", "x-forwarded-proto": "https" }, "POST")
      expect(foreign.status).toBe(403)
      expect((await sendToHost(publicServer.port, "/_vitehub", { host: "other.example.com" })).status).toBe(404)
      expect((await sendToHost(publicServer.port, "/_vitehub", { host: "shop.example.com" })).location).toBeTruthy()
    }
    finally {
      await publicServer.close()
    }
  }, 120_000)
})

it("uses Worker bindings for proxy trust and the production Forms origin", async () => {
  const root = await createProject({
    "package.json": JSON.stringify({ name: "worker-request-policy", private: true, type: "module" }),
    "server/routes/api/url.ts": echo,
    "server/routes/api/contact.post.ts": [
      "import * as v from 'valibot'",
      "import { defineForm, handleFormRequest } from 'vite-hub/forms'",
      "const form = defineForm({ schema: v.object({ message: v.string() }), store: false, onSubmit: ({ data }) => Response.json(data) })",
      "export default (event) => handleFormRequest('contact', form, event.req)",
    ].join("\n"),
  })
  const { nitro } = (await import("nitro/vite" as string)) as { nitro: () => unknown }
  const builder = await createBuilder({ cacheDir: `${root}.vite-cache`, logLevel: "silent", plugins: [vitehub({ host: "cloudflare" }), nitro()], root } as never)
  await builder.buildApp()

  const output = join(root, ".output/server")
  const modules = (await readdir(output, { recursive: true })).filter(file => file.endsWith(".mjs"))
  const startWorker = (bindings: Record<string, string>) => new Miniflare({
    bindings,
    compatibilityDate: "2026-04-20",
    compatibilityFlags: ["nodejs_compat", "nodejs_compat_do_not_populate_process_env"],
    modules: ["index.mjs", ...modules.filter(file => file !== "index.mjs")].map(file => ({ path: join(output, file), type: "ESModule" })),
    modulesRoot: output,
  })
  const proxyWorker = startWorker({ VITEHUB_TRUST_PROXY: "1" })
  try {
    const result = await proxyWorker.dispatchFetch("http://upstream.example.com/api/url", { headers: { "x-forwarded-proto": "https" } })
    expect(await result.json()).toMatchObject({ url: "https://upstream.example.com/api/url", req: "http://upstream.example.com/api/url" })
  }
  finally {
    await proxyWorker.dispose()
  }

  const origin = "https://shop.example.com"
  const formWorker = startWorker({ VITEHUB_PUBLIC_URL: origin })
  try {
    const submit = (submitter: string) => formWorker.dispatchFetch("http://upstream.example.com/api/contact", {
      method: "POST",
      headers: { "content-type": "application/json", origin: submitter, "x-forwarded-host": "upstream.example.com" },
      body: JSON.stringify({ message: "Hello" }),
    })
    const allowed = await submit(origin)
    expect(allowed.status).toBe(200)
    expect(await allowed.json()).toEqual({ message: "Hello" })
    expect((await submit("http://upstream.example.com")).status).toBe(403)
  }
  finally {
    await formWorker.dispose()
  }
}, 120_000)
