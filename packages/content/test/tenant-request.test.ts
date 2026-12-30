import { defineContentPlugin, memory } from "comark-content"
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest"
import { z } from "zod"

import { documents } from "../src/collections.ts"
import { contentPreviewFrameParameter, defineContent, defineContentChangesHandler, defineContentHandler, defineContentLlmsHandler, defineContentMarkdownHandler, defineContentMcpHandler, defineContentPreviewPlugin, defineContentRssHandler, defineContentSitemapHandler } from "../src/index.ts"
import { contentRefGrant, signContentRefToken } from "../src/preview.ts"
import { defineContentTenantsPlugin } from "../src/tenant-plugin.ts"
import { contentTenantRequests } from "../src/tenant-request.ts"
import { historyWorkspace } from "./history-workspace.ts"

import type { ContentAuthorize } from "../src/index.ts"

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

const site = (request: Request) => request.headers.get("x-site")
const at = (tenant: string | null, path = "/api/content/get/posts/hello", cookie?: string) => new Request(`https://${(tenant ?? "base").replaceAll(" ", "-").toLowerCase()}.test${path}`, {
  headers: { ...(tenant === null ? {} : { "x-site": tenant }), ...(cookie ? { cookie } : {}) },
})

type SetupOptions = Partial<Pick<NonNullable<Parameters<typeof defineContent>[0]>, "cache" | "plugins" | "route" | "seo">> & { authorize?: ContentAuthorize, authorizeDraftRender?: (caller: { tenant: string | null }) => boolean }

async function setup(options: SetupOptions = {}) {
  const workspace = await historyWorkspace(cleanup)
  const content = defineContent({
    workspace,
    tenants: { resolve: ({ request }) => site(request) },
    collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() }, url: "/blog/:id" }) },
    logger: false,
    ...options,
  })
  cleanup.push(() => content.dispose())
  for (const [tenant, title] of [["a", "In a"], ["b", "In b"]] as const) {
    await content.tenant(tenant).collection("posts").save("hello", { data: { title } })
    await content.tenant(tenant).publish()
  }
  await content.base.collection("posts").save("hello", { data: { title: "Base" } })
  await content.base.publish()
  return content
}

function served<TResult>(content: object, request: Request, callback: () => TResult | Promise<TResult>): Promise<TResult> {
  return contentTenantRequests(content).run(request, callback)
}

async function previewCookie(content: Awaited<ReturnType<typeof setup>>, tenant: string | null): Promise<string> {
  const request = at(tenant, "/_vitehub")
  const { setCookie } = await served(content, request, () => content.preview.enable(request))
  return setCookie.split(";", 1)[0]!
}

describe("the tenant of a request", { timeout: 30_000 }, () => {
  it("answers two hosts with the documents of their tenants from one handler", async () => {
    const content = await setup()
    const handler = defineContentHandler(content)
    const title = async (tenant: string | null) => (await (await handler.fetch(at(tenant))).json() as { data: { title: string } }).data.title

    expect(await title("a")).toBe("In a")
    expect(await title("b")).toBe("In b")
    expect(await title(null)).toBe("Base")

    const own = { fetch: async (request: Request) => (await (await content.forRequest(request)).collection("posts").get("hello"))?.data.title }
    expect(await own.fetch(at("a"))).toBe("In a")
    expect(await own.fetch(at("b"))).toBe("In b")
    expect(await own.fetch(at(null))).toBe("Base")
  })

  it("reads the draft of the tenant whose preview cookie the request carries, and ignores the cookie on another tenant", async () => {
    const content = await setup()
    await content.tenant("a").collection("posts").save("hello", { data: { title: "Draft in a" } })
    const handler = defineContentHandler(content)
    const cookie = await previewCookie(content, "a")
    const title = async (tenant: string | null, cookie: string) => {
      const response = await handler.fetch(at(tenant, undefined, cookie))
      expect(response.status).toBe(200)
      return await response.json()
    }

    expect(await title("a", cookie)).toMatchObject({ data: { title: "Draft in a" } })
    expect(await title("b", cookie)).toMatchObject({ data: { title: "In b" } })
    expect(await title(null, cookie)).toMatchObject({ data: { title: "Base" } })
    expect(await title("a", await previewCookie(content, null))).toMatchObject({ data: { title: "In a" } })
  })

  it("previews only the tenant of the preview cookie, in every read that binds a tenant", async () => {
    const content = await setup()
    for (const runtime of [content.tenant("a"), content.tenant("b"), content.base]) await runtime.collection("posts").save("hello", { data: { title: "Secret draft" } })
    const read = async (runtime: typeof content.base) => [
      (await runtime.collection("posts").get("hello"))?.data.title,
      (await runtime.collection("posts").list()).items.map(item => item.data.title).join(),
      (await runtime.get((await runtime.list("posts"))[0]!.path))?.data.title,
      (await runtime.list("posts")).map(file => file.data.title).join(),
    ]
    const nitroApp = { fetch: async (request: Request) => Response.json({ a: await read(content.tenant("a")), b: await read(content.tenant("b")), base: await read(content.base), request: await read(await content.forRequest(request)) }) }
    defineContentPreviewPlugin(content)(nitroApp)
    defineContentTenantsPlugin(async () => content)(nitroApp)
    const page = async (tenant: string | null) => await (await nitroApp.fetch(at(tenant, "/blog/hello", await previewCookie(content, tenant)))).json()
    const all = (title: string) => [title, title, title, title]

    expect(await page("a")).toEqual({ a: all("Secret draft"), b: all("In b"), base: all("Base"), request: all("Secret draft") })
    expect(await page(null)).toEqual({ a: all("In a"), b: all("In b"), base: all("Secret draft"), request: all("Secret draft") })
  })

  it("shows a preview frame only in the tenant that signed it, not in another tenant or the base that the page also reads", async () => {
    vi.stubEnv("VITEHUB_CONTENT_KEY", Buffer.alloc(32, 7).toString("base64"))
    const content = await setup()
    for (const runtime of [content.tenant("a"), content.tenant("b"), content.base]) await runtime.collection("posts").save("hello", { data: { title: "Secret draft" } })
    const read = async (runtime: typeof content.base) => [
      (await runtime.collection("posts").get("hello"))?.data.title,
      (await runtime.collection("posts").list()).items.map(item => item.data.title).join(),
      (await runtime.get((await runtime.list("posts"))[0]!.path))?.data.title,
      (await runtime.list("posts")).map(file => file.data.title).join(),
      (await runtime.sitemap()).length,
    ]
    const nitroApp = { fetch: async (_request: Request) => Response.json({ a: await read(content.tenant("a")), b: await read(content.tenant("b")), base: await read(content.base) }) }
    defineContentPreviewPlugin(content)(nitroApp)
    const frame = async (tenant: string | null) => {
      const url = `/blog/hello?${contentPreviewFrameParameter}`
      const { token } = await served(content, at(tenant, url), () => content.preview.sign({ collection: "posts", id: "hello" }))
      const request = new Request(at(tenant, url), {
        method: "POST",
        headers: { ...(tenant === null ? {} : { "x-site": tenant }), "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" },
        body: new URLSearchParams({ [contentPreviewFrameParameter]: JSON.stringify({ token, document: { collection: "posts", id: "hello", data: { title: "On screen" } } }) }),
      })
      return await (await served(content, request, () => nitroApp.fetch(request))).json()
    }
    const all = (title: string, published = title) => [title, title, published, published, 1]

    expect(await frame("a")).toEqual({ a: all("On screen", "In a"), b: all("In b"), base: all("Base") })
    expect(await frame(null)).toEqual({ a: all("In a"), b: all("In b"), base: all("On screen", "Base") })
  })

  it("ignores a preview or link cookie of another tenant on a github() ref, but refuses a link of another tenant in the URL", async () => {
    const content = await setup()
    const foreign = await previewCookie(content, "a")
    const { token: own } = await signContentRefToken("docs", "main", 3600, "b")
    const { token: other } = await signContentRefToken("docs", "main", 3600, "a")
    const request = (url: string, cookie: string) => new Request(`https://b.test/tree/main/-/${url}`, { headers: { cookie } })

    expect(await contentRefGrant(request("", foreign), "docs", "main", "b")).toBeUndefined()
    expect(await contentRefGrant(request("", `${foreign}; vitehub-content-token=${own}`), "docs", "main", "b")).toBe("token")
    expect(await contentRefGrant(request("", `vitehub-content-token=${other}`), "docs", "main", "b")).toBeUndefined()
    await expect(contentRefGrant(request(`?vitehub-content-token=${other}`, `vitehub-content-token=${own}`), "docs", "main", "b")).rejects.toMatchObject({ code: "CONTENT_TENANT_MISMATCH" })
  })

  it("runs plugin methods and hub methods on the collections of the bound tenant", async () => {
    const titles = defineContentPlugin(() => ({ name: "titles", setup: instance => ({ titles: async () => (await instance.snapshot()).items.map(item => item.data.title) }) }))
    const content = await setup({ plugins: [titles()] })
    await content.tenant("b").collection("posts").save("hello", { data: { title: "Draft in b" } })
    const read = async (runtime: typeof content.base) => {
      const method: unknown = Reflect.get(runtime, "titles")
      const pinned: unknown = Reflect.get(runtime, "withRefs")
      if (!(method instanceof Function) || !(pinned instanceof Function)) throw new Error("The bound runtime lacks a method.")
      return [await method(), (await pinned({ posts: "draft" }).from("posts").list()).map((file: { data: { title: string } }) => file.data.title)]
    }

    expect(await read(content.tenant("b"))).toEqual([["In b"], ["Draft in b"]])
    expect(await read(content.tenant("a"))).toEqual([["In a"], ["In a"]])
    expect(await read(content.base)).toEqual([["Base"], ["Base"]])
  })

  it("has no reads on content: each read names its tenant, in a request and outside one", async () => {
    const content = await setup()
    expect(Object.keys(content).sort()).toEqual(["base", "dispose", "forRequest", "hasPolicy", "live", "preview", "publishDue", "robots", "route", "seo", "sources", "tenant", "tenants"])
    expect(Object.keys(content.tenants)).toEqual(["list", "remove"])
    for (const member of ["collection", "publish", "can", "get", "list", "sitemap", "history", "check", "getSource", "handler"]) {
      expect(member in content).toBe(false)
      expect(() => Reflect.get(content, member)()).toThrow(expect.objectContaining({ code: "CONTENT_TENANT_REQUIRED", fix: expect.stringMatching(/content\.forRequest\(request\).*content\.tenant\(id\).*content\.base/) }))
    }
    for (const member of ["cache", "sessions", "instances"]) {
      expect(member in content).toBe(false)
      expect(() => Reflect.get(content, member)).toThrow(expect.objectContaining({ code: "CONTENT_TENANT_REQUIRED" }))
    }
    expect(Reflect.get(content, "then")).toBeUndefined()
    // @ts-expect-error with tenants, content has no reads
    void content.list
    // @ts-expect-error with tenants, content has no document operations
    void content.collection
    // @ts-expect-error the request scope is internal
    void content.tenants.run
    expectTypeOf(content.base.list).toBeFunction()
    expectTypeOf(content.tenant("a").sitemap).toBeFunction()
    expectTypeOf(content.forRequest).returns.resolves.toEqualTypeOf<typeof content.base>()
    const plain = () => defineContent({ access: "public", sources: {} })
    expectTypeOf<ReturnType<typeof plain>["list"]>().toBeFunction()
    expectTypeOf<ReturnType<typeof plain>["collection"]>().toBeFunction()

    expect((await content.base.collection("posts").get("hello"))?.data.title).toBe("Base")
    expect((await content.tenant("a").collection("posts").get("hello"))?.data.title).toBe("In a")
    expect((await content.tenant("a").list("posts")).map(file => file.data.title)).toEqual(["In a"])
    expect((await content.forRequest(at("b"))).tenant).toBe("b")
    expect(await content.forRequest(at(null))).toBe(content.base)
    expect(await content.forRequest(at("a"))).toBe(content.tenant("a"))
  })

  it("requires a binding when the options type leaves tenants optional", () => {
    const create = (options: NonNullable<Parameters<typeof defineContent>[0]>) => defineContent(options)
    expectTypeOf<ReturnType<typeof create>>().not.toHaveProperty("list")
  })

  it("keeps the request tenant during a plugin read bound to another tenant", async () => {
    const request = at("a")
    const identity = defineContentPlugin(() => ({ name: "identity", setup: () => ({ requestTenant: async () => (await content.forRequest(request)).tenant }) }))
    const content: Awaited<ReturnType<typeof setup>> = await setup({ plugins: [identity()] })
    const read: unknown = Reflect.get(content.tenant("b"), "requestTenant")
    if (!(read instanceof Function)) throw new Error("Missing requestTenant plugin method")
    expect(await served(content, request, () => read())).toBe("a")
    expect(await read()).toBe("a")
  })

  it("resolves the tenant once for each request, and keeps the tenant of the request that ViteHub serves", async () => {
    const resolve = vi.fn(({ request }: { request: Request }) => site(request))
    const workspace = await historyWorkspace(cleanup)
    const content = defineContent({ workspace, tenants: { resolve }, collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) }, logger: false })
    cleanup.push(() => content.dispose())
    const request = at("a")
    await content.forRequest(request)
    await content.forRequest(request)
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(await served(content, request, async () => (await content.forRequest(at("b"))).tenant)).toBe("a")
    expect(resolve).toHaveBeenCalledTimes(1)
  })

  it("answers a request whose resolve returns an invalid tenant id with CONTENT_TENANT_ID_INVALID", async () => {
    const content = await setup()
    const response = await defineContentHandler(content).fetch(at("Not a tenant"))
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: "CONTENT_TENANT_ID_INVALID" })
    await expect(content.forRequest(at("Not a tenant"))).rejects.toMatchObject({ code: "CONTENT_TENANT_ID_INVALID" })
  })

  it("asks authorize and authorizeDraftRender with the tenant of the request", async () => {
    const authorize = vi.fn<ContentAuthorize>(() => true)
    const authorizeDraftRender = vi.fn(() => true)
    const content = await setup({ authorize, authorizeDraftRender })

    expect((await defineContentHandler(content).fetch(at("b"))).status).toBe(200)
    expect(authorize).toHaveBeenLastCalledWith({ user: null, action: "read", tenant: "b" })
    expect(await (await content.forRequest(at("a"))).canRenderDraft({ user: null })).toBe(true)
    expect(authorizeDraftRender).toHaveBeenLastCalledWith({ user: null, tenant: "a" })
  })

  it("reads each tenant with tenants: true, and has no tenant for a request", async () => {
    const workspace = await historyWorkspace(cleanup)
    const content = defineContent({ workspace, tenants: true, collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) }, logger: false })
    cleanup.push(() => content.dispose())
    await content.base.collection("posts").save("hello", { data: { title: "Base" } })
    await content.base.publish()
    await content.tenant("a").collection("posts").save("hello", { data: { title: "In a" } })
    await content.tenant("a").publish()

    expect("collection" in content).toBe(false)
    await expect(content.forRequest(at("a"))).rejects.toMatchObject({ code: "CONTENT_TENANT_REQUIRED" })
    expect((await content.tenant("a").list("posts")).map(file => file.data.title)).toEqual(["In a"])
    expect((await content.base.list("posts")).map(file => file.data.title)).toEqual(["Base"])
    expect(await (await defineContentHandler(content).fetch(at("a"))).json()).toMatchObject({ data: { title: "Base" } })
  })

  it("keeps every read on content without tenants, and gives a request the base content", async () => {
    const workspace = await historyWorkspace(cleanup)
    const content = defineContent({ workspace, collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) }, logger: false })
    cleanup.push(() => content.dispose())
    await content.collection("posts").save("hello", { data: { title: "Base" } })
    await content.publish()
    expect((await content.list("posts")).map(file => file.data.title)).toEqual(["Base"])
    expect(await content.forRequest(at("a"))).toBe(content.base)
    expect((await content.base.list("posts")).map(file => file.data.title)).toEqual(["Base"])
  })

  it("refuses a share link of one tenant on another tenant or on the base content", async () => {
    const { token } = await signContentRefToken("docs", "main", 3600, "a")
    const link = new Request(`https://a.test/tree/main/-/?vitehub-content-token=${token}`)
    expect(await contentRefGrant(link, "docs", "main", "a")).toBe("token")
    await expect(contentRefGrant(link, "docs", "main", "b")).rejects.toMatchObject({ code: "CONTENT_TENANT_MISMATCH" })
    await expect(contentRefGrant(link, "docs", "main")).rejects.toMatchObject({ code: "CONTENT_TENANT_MISMATCH" })
    const { token: base } = await signContentRefToken("docs", "main", 3600)
    await expect(contentRefGrant(new Request(`https://a.test/tree/main/-/?vitehub-content-token=${base}`), "docs", "main", "a")).rejects.toMatchObject({ code: "CONTENT_TENANT_MISMATCH" })
  })

  it("runs every request of the app in its tenant and answers an invalid tenant id with 400", async () => {
    const content = await setup()
    const nitroApp = { fetch: async (_request: Request) => Response.json((await (await content.forRequest(new Request("https://other.test/"))).collection("posts").get("hello"))?.data.title) }
    defineContentTenantsPlugin(async () => content)(nitroApp)
    expect(await (await nitroApp.fetch(at("a"))).json()).toBe("In a")
    expect(await (await nitroApp.fetch(at(null))).json()).toBe("Base")
    const invalid = await nitroApp.fetch(at("Not a tenant"))
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toMatchObject({ code: "CONTENT_TENANT_ID_INVALID" })
  })

  it("serves the tenant of the request from each reader without the tenants plugin", async () => {
    const content = await setup({ seo: { sitemap: true, rss: true, llms: true, markdown: true, mcp: true } })
    for (const tenant of ["a", "b"]) {
      await content.tenant(tenant).collection("posts").save(`only-${tenant}`, { data: { title: `Only in ${tenant}` } })
      await content.tenant(tenant).publish()
    }
    const markdown = defineContentMarkdownHandler(content)
    const call = (tenant: string) => new Request(at(tenant, "/mcp"), {
      method: "POST",
      headers: { "x-site": tenant, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list-pages", arguments: {} } }),
    })
    const readers: Array<(tenant: string) => unknown> = [
      tenant => defineContentSitemapHandler(content).fetch(at(tenant, "/sitemap.xml")),
      tenant => defineContentRssHandler(content).fetch(at(tenant, "/rss.xml")),
      tenant => defineContentLlmsHandler(content).fetch(at(tenant, "/llms.txt")),
      tenant => defineContentMcpHandler(content).fetch(call(tenant)),
      tenant => markdown({ req: at(tenant, `/blog/only-${tenant}.md`) }),
    ]
    for (const read of readers) {
      for (const [tenant, other] of [["a", "b"], ["b", "a"]] as const) {
        const response = await read(tenant)
        if (!(response instanceof Response)) throw new TypeError("The reader gave no Response.")
        const text = await response.text()
        expect(text).toMatch(new RegExp(`only[- ](?:in )?${tenant}`, "i"))
        expect(text).not.toMatch(new RegExp(`only[- ](?:in )?${other}`, "i"))
      }
    }
    expect((await defineContentSitemapHandler(content).fetch(at("Not a tenant", "/sitemap.xml"))).status).toBe(400)
    expect(await markdown({ req: at("Not a tenant", "/blog/hello.md") })).toMatchObject({ status: 400 })
    const page = { req: at("Not a tenant", "/blog/hello"), res: { headers: new Headers(), errHeaders: new Headers() } }
    expect(await markdown(page, async () => new Response("<p>Hello</p>", { headers: { "content-type": "text/html" } }))).toMatchObject({ status: 400 })
    const changes = await defineContentChangesHandler(content).fetch(at("a", "/api/content/changes"))
    expect(changes.status).toBe(200)
    await changes.body?.cancel()
  })

  it("keeps the read policy on the content of one tenant", async () => {
    const gated = await setup({ authorize: ({ user, tenant }) => user?.id === tenant })
    const handler = defineContentHandler(gated.tenant("a"), { user: request => request.headers.has("x-user") ? { id: request.headers.get("x-user")! } : null })
    const signedIn = (user: string) => new Request("https://site.test/api/content/get/posts/hello", { headers: { "x-user": user } })
    expect((await handler.fetch(new Request("https://site.test/api/content/get/posts/hello"))).status).toBe(401)
    expect((await handler.fetch(signedIn("b"))).status).toBe(403)
    expect(await (await handler.fetch(signedIn("a"))).json()).toMatchObject({ data: { title: "In a" } })

    const closed = await setup({ route: false })
    expect((await defineContentHandler(closed.tenant("a")).fetch(at("a"))).status).toBe(404)
  })

  it("serves the pages, SEO files, history, check, cache, and sources of the request's tenant", async () => {
    const content = await setup({ seo: { site: "https://site.test", sitemap: true, rss: true, llms: true } })
    await content.tenant("a").collection("posts").save("only-a", { data: { title: "Only in a" } })
    await content.tenant("a").collection("posts").save("hello", { data: { title: "In a again" } })
    await content.tenant("a").publish()
    const a = content.tenant("a")

    const fetched = async (handler: { fetch(request: Request): Response | Promise<Response> }, request: Request) => await (await served(content, request, () => handler.fetch(request))).text()
    expect(await fetched(defineContentSitemapHandler(content), at("a", "/sitemap.xml"))).toContain("/blog/only-a")
    expect(await fetched(defineContentLlmsHandler(content), at("a", "/llms.txt"))).toContain("Only in a")
    expect(await fetched(defineContentSitemapHandler(content), at(null, "/sitemap.xml"))).not.toContain("/blog/only-a")
    expect((await a.sitemap()).map(entry => entry.loc)).toContain("https://site.test/blog/only-a")
    expect(await a.rss()).toContain("Only in a")
    expect(await a.llms()).toContain("Only in a")
    const full = (tenant: string | null) => fetched(defineContentLlmsHandler(content), at(tenant, "/llms-full.txt"))
    for (let read = 0; read < 2; read++) {
      expect(await full("a")).toContain("# Only in a")
      expect(await full("b")).not.toContain("Only in a")
      expect(await full(null)).not.toContain("Only in a")
    }
    expect((await a.pages()).map(page => page.title)).toContain("Only in a")
    expect((await a.page("/blog/only-a"))?.content).toContain("Only in a")
    expect(await a.markdown("/blog/hello.md")).toContain("In a again")
    expect(await a.hasMarkdown("/blog/only-a.md")).toBe(true)
    expect(await content.base.hasMarkdown("/blog/only-a.md")).toBe(false)
    expect((await a.history("/blog/hello"))?.entries).toHaveLength(2)
    expect((await content.base.history("/blog/hello"))?.entries).toHaveLength(1)
    expect((await a.check()).collections).toMatchObject([{ collection: "posts", documents: 2 }])
    expect((await a.navigation(["posts"])).length).toBeGreaterThan(0)

    await a.list("posts")
    expect(await a.cache.keys("posts")).not.toEqual([])
    expect(await content.base.cache.keys("posts")).toEqual([])
    expect(a.getSource("posts")).not.toBe(content.base.getSource("posts"))
    expect(a.instances.find(instance => instance.name === "posts")).not.toBe(content.base.instances.find(instance => instance.name === "posts"))
  })

  it("keeps the cache of each tenant apart on one shared driver, and the keys of the base content as they were", async () => {
    const driver = memory()
    const content = await setup({ cache: { driver } })
    const titles = async (tenant: string | null) => (await (tenant === null ? content.base : content.tenant(tenant)).list("posts")).map(file => file.data.title)

    expect(await titles("a")).toEqual(["In a"])
    expect(await titles("b")).toEqual(["In b"])
    expect(await titles(null)).toEqual(["Base"])
    const keys = await driver.getKeys("", {})
    expect(keys).toEqual(expect.arrayContaining([expect.stringMatching(/^vitehub-content-v\d+:posts:manifest$/), expect.stringMatching(/^tenant:a:vitehub-content-v\d+:posts:manifest$/)]))
  })

  it("fails preview and link signing outside a request with CONTENT_TENANT_REQUIRED", async () => {
    const content = await setup()
    const event = at("a", "/_vitehub")
    await expect(content.preview.enable(event)).rejects.toMatchObject({ code: "CONTENT_TENANT_REQUIRED" })
    await expect(content.preview.sign({ collection: "posts", id: "hello" })).rejects.toMatchObject({ code: "CONTENT_TENANT_REQUIRED" })
    expect((await served(content, event, () => content.preview.sign({ collection: "posts", id: "hello" }))).token).toMatch(/^f1\./)
  })

  it("disposes the hubs of a tenant that leaves the runtime map, and of every open tenant on dispose", async () => {
    const content = await setup()
    const collectionOf = (tenant: string) => content.tenant(tenant).instances.find(instance => instance.name === "posts")!
    const first = collectionOf("t0")
    const held = content.tenant("t0")
    for (let index = 1; index <= 64; index++) collectionOf(`t${index}`)

    expect(first.status).toBe("disposed")
    expect(await held.collection("posts").get("hello")).toBeNull()
    const open = collectionOf("t64")
    expect(open.status).not.toBe("disposed")
    await content.dispose()
    expect(open.status).toBe("disposed")
  })
})
