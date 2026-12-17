import { createOperationRegistry } from "@vite-hub/internal/operations"
import { shouldBypassCache } from "@vite-hub/internal/runtime/cache-bypass"
import { H3 } from "h3"
import { afterEach, expect, it, vi } from "vitest"
import { z } from "zod"

import { documents } from "../src/collections.ts"
import { contentPreviewCookieName, defineContent, defineContentPreviewPlugin } from "../src/index.ts"
import { contentOperations, installContentRender } from "../src/operations.ts"
import { historyWorkspace } from "./history-workspace.ts"

import type { DefineContentOptions } from "../src/index.ts"

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.render"))
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

async function setup(options: Pick<DefineContentOptions, "authorize" | "authorizeDraftRender"> = { authorizeDraftRender: () => true }) {
  const workspace = await historyWorkspace(cleanup)
  const content = defineContent({
    workspace,
    authorize: () => true,
    collections: { posts: documents({ path: "posts/**/*.md", fields: { title: z.string() } }) },
    logger: false,
    ...options,
  })
  cleanup.push(() => content.dispose())
  const posts = content.collection("posts")
  await posts.save("hello", { data: { title: "Published" }, body: "# Hello" })
  await content.publish()
  await posts.save("hello", { data: { title: "Draft" }, body: "# Hello" })
  vi.stubGlobal(Symbol.for("vitehub.content.module"), async () => ({ default: content }))

  const requests: Request[] = []
  const cacheBypass: boolean[] = []
  const app = new H3()
    .get("/blog/hello", async () => {
      cacheBypass.push(shouldBypassCache())
      return new Response(`<h1>${(await posts.get("hello"))?.data.title}</h1>`, { headers: { "content-type": "text/html" } })
    })
    .get("/big", () => new Response("x".repeat(300_000), { headers: { "content-type": "text/html" } }))
    .get("/moved", () => new Response(null, { status: 302, headers: { location: "/blog/hello" } }))
  const nitroApp = { fetch: (request: Request) => app.fetch(request) }
  defineContentPreviewPlugin(content)(nitroApp)
  installContentRender(async (request) => {
    requests.push(request)
    return await nitroApp.fetch(request)
  })
  return { cacheBypass, nitroApp, requests }
}

async function render(input: Record<string, unknown>, surface: "mcp" | "agent" = "mcp") {
  const registry = createOperationRegistry([{ operations: contentOperations }])
  return await registry.call("content.render", input, { app: { access: { mode: "local", sections: "all" }, ...(surface === "mcp" ? { request: new Request("https://site.test/_vitehub/rpc/content.render", { method: "POST" }) } : { actor: { id: "editor" } }), user: null }, caller: surface })
}

it("renders drafts without serializing a credential and bypasses the cache", async () => {
  const { cacheBypass, requests } = await setup()

  expect(await render({ path: "/blog/hello" })).toMatchObject({ ok: true, output: { ref: "draft", status: 200, html: "<h1>Draft</h1>", truncated: false } })
  expect(await render({ path: "/blog/hello", ref: "published" })).toMatchObject({ ok: true, output: { ref: "published", html: "<h1>Published</h1>" } })
  expect(cacheBypass[0]).toBe(true)
  expect(requests.map(request => [...request.headers])).toEqual([[["accept", "text/html"]], [["accept", "text/html"]]])
})

it("keeps draft reads off for a visitor, with or without the same path", async () => {
  const { cacheBypass, nitroApp } = await setup()
  await render({ path: "/blog/hello" })

  const visitor = await nitroApp.fetch(new Request("https://site.test/blog/hello"))
  expect(await visitor.text()).toBe("<h1>Published</h1>")
  expect(cacheBypass).toEqual([true, false])
  const forged = await nitroApp.fetch(new Request("https://site.test/blog/hello", { headers: { cookie: `${contentPreviewCookieName}=v1.9999999999.forged` } }))
  expect(await forged.text()).toBe("<h1>Published</h1>")
})

it.each(["https://other.test/blog/hello", "//other.test/blog/hello", "blog/hello", "/\\other.test", "http:other.test", "/path/..//other.test"])("refuses %s", async (path) => {
  const { requests } = await setup()

  expect(await render({ path })).toMatchObject({ failure: { status: 400 }, ok: false })
  expect(requests).toEqual([])
})

it("does not render a draft without collection read-draft access", async () => {
  const { requests } = await setup({ authorize: () => false, authorizeDraftRender: () => true })

  expect(await render({ path: "/blog/hello" })).toMatchObject({ failure: { status: 403 }, ok: false })
  expect(requests).toEqual([])
})

it("does not infer an unrestricted grant from collection access when a document is denied", async () => {
  const { requests } = await setup({ authorize: ({ id }) => id === undefined })

  expect(await render({ path: "/blog/hello" })).toMatchObject({ failure: { status: 403 }, ok: false })
  expect(requests).toEqual([])
  expect(await render({ path: "/blog/hello", ref: "published" })).toMatchObject({ ok: true, output: { html: "<h1>Published</h1>" } })
})

it("renders for an in-app Actor without an RPC request", async () => {
  const { requests } = await setup({ authorizeDraftRender: ({ actor }) => actor?.id === "editor" })

  expect(await render({ path: "/blog/hello" }, "agent")).toMatchObject({ ok: true, output: { html: "<h1>Draft</h1>" } })
  expect(await render({ path: "/blog/hello", ref: "published" }, "agent")).toMatchObject({ ok: true, output: { html: "<h1>Published</h1>" } })
  expect(requests[0]?.url).toBe("http://localhost/blog/hello")
})

it("cuts a large page and reports a redirect without following it", async () => {
  await setup()

  const big = await render({ path: "/big" })
  expect(big).toMatchObject({ ok: true, output: { truncated: true } })
  expect(String(Reflect.get(Object(big.ok ? big.output : undefined), "html")).length).toBe(256 * 1_024)
  expect(await render({ path: "/moved" })).toMatchObject({ ok: true, output: { status: 302, location: "/blog/hello" } })
})
