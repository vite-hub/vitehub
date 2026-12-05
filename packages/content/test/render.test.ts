import { createOperationRegistry, runOperation } from "@vite-hub/internal/operations"
import { H3 } from "h3"
import { afterEach, expect, it, vi } from "vitest"
import { z } from "zod"

import { documents } from "../src/collections.ts"
import { contentPreviewCookieName, defineContent, defineContentPreviewPlugin } from "../src/index.ts"
import { contentOperations, installContentRender } from "../src/operations.ts"
import { historyWorkspace } from "./history-workspace.ts"

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.render"))
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

async function setup(authorize: () => boolean = () => true) {
  vi.stubEnv("VITEHUB_CONTENT_KEY", Buffer.alloc(32, 7).toString("base64"))
  const workspace = await historyWorkspace(cleanup)
  const content = defineContent({
    workspace,
    authorize,
    collections: { posts: documents({ path: "posts/**/*.md", fields: { title: z.string() } }) },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  const posts = content.collection("posts")
  await posts.save("hello", { data: { title: "Published" }, body: "# Hello" })
  await content.publish()
  await posts.save("hello", { data: { title: "Draft" }, body: "# Hello" })
  vi.stubGlobal(Symbol.for("vitehub.content.module"), async () => ({ default: content }))

  const requests: Request[] = []
  const app = new H3()
    .get("/blog/hello", async () => new Response(`<h1>${(await posts.get("hello"))?.data.title}</h1>`, { headers: { "content-type": "text/html" } }))
    .get("/big", () => new Response("x".repeat(300_000), { headers: { "content-type": "text/html" } }))
    .get("/moved", () => new Response(null, { status: 302, headers: { location: "/blog/hello" } }))
  const nitroApp = { fetch: (request: Request) => app.fetch(request) }
  defineContentPreviewPlugin(content)(nitroApp)
  installContentRender(async (request) => {
    requests.push(request)
    return await nitroApp.fetch(request)
  })
  return { nitroApp, requests }
}

async function render(input: Record<string, unknown>) {
  const registry = createOperationRegistry([{ operations: contentOperations }])
  return await runOperation(registry, "content.render", input, {
    access: { mode: "local", sections: "all" },
    request: new Request("https://site.test/_vitehub/rpc", { method: "POST" }),
    surface: "mcp",
    user: null,
  })
}

it("renders a page from the draft by default, and from published on request", async () => {
  const { requests } = await setup()

  expect(await render({ path: "/blog/hello" })).toMatchObject({ ok: true, value: { ref: "draft", status: 200, html: "<h1>Draft</h1>", truncated: false } })
  expect(await render({ path: "/blog/hello", ref: "published" })).toMatchObject({ ok: true, value: { ref: "published", html: "<h1>Published</h1>" } })
  expect(requests[0]?.headers.get("cookie")).toContain(`${contentPreviewCookieName}=`)
  expect(requests[1]?.headers.get("cookie")).toBeNull()
})

it("keeps draft reads off for a visitor, with or without the same path", async () => {
  const { nitroApp } = await setup()
  await render({ path: "/blog/hello" })

  const visitor = await nitroApp.fetch(new Request("https://site.test/blog/hello"))
  expect(await visitor.text()).toBe("<h1>Published</h1>")
  const forged = await nitroApp.fetch(new Request("https://site.test/blog/hello", { headers: { cookie: `${contentPreviewCookieName}=v1.9999999999.forged` } }))
  expect(await forged.text()).toBe("<h1>Published</h1>")
})

it.each(["https://evil.test/blog/hello", "//evil.test/blog/hello", "blog/hello", "/\\evil.test", "http:evil.test"])("refuses %s", async (path) => {
  const { requests } = await setup()

  expect(await render({ path })).toMatchObject({ ok: false, status: 400 })
  expect(requests).toEqual([])
})

it("does not mint a draft grant for a caller without read-draft access", async () => {
  const { requests } = await setup(() => false)

  expect(await render({ path: "/blog/hello" })).toMatchObject({ ok: false, status: 403 })
  expect(requests).toEqual([])
})

it("cuts a large page and reports a redirect without following it", async () => {
  await setup()

  const big = await render({ path: "/big" })
  expect(big).toMatchObject({ ok: true, value: { truncated: true } })
  expect(String(Reflect.get(Object(big.ok ? big.value : undefined), "html")).length).toBe(256 * 1_024)
  expect(await render({ path: "/moved" })).toMatchObject({ ok: true, value: { status: 302, location: "/blog/hello" } })
})
