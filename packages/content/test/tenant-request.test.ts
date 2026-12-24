import { memory } from "comark-content"
import { afterEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { documents } from "../src/collections.ts"
import { contentPreviewFrameParameter, defineContent, defineContentHandler, defineContentLlmsHandler, defineContentPreviewPlugin, defineContentSitemapHandler } from "../src/index.ts"
import { contentRefGrant, signContentRefToken } from "../src/preview.ts"
import { defineContentTenantsPlugin } from "../src/tenant-plugin.ts"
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

type SetupOptions = Partial<Pick<NonNullable<Parameters<typeof defineContent>[0]>, "cache" | "seo">> & { authorize?: ContentAuthorize, authorizeDraftRender?: (caller: { tenant: string | null }) => boolean }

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

async function previewCookie(content: Awaited<ReturnType<typeof setup>>, tenant: string | null): Promise<string> {
  const request = at(tenant, "/_vitehub")
  const { setCookie } = await content.tenants.run(request, () => content.preview.enable(request))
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

    const own = { fetch: (request: Request) => content.tenants.run(request, async () => (await content.collection("posts").get("hello"))?.data.title) }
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

  it("shows a preview frame only in the tenant that signed it, not in another tenant or the base that the page also reads", async () => {
    vi.stubEnv("VITEHUB_CONTENT_KEY", Buffer.alloc(32, 7).toString("base64"))
    const content = await setup()
    for (const runtime of [content.tenant("a"), content.tenant("b"), content.base]) await runtime.collection("posts").save("hello", { data: { title: "Secret draft" } })
    const read = async (runtime: Pick<typeof content.base, "collection">) => [
      (await runtime.collection("posts").get("hello"))?.data.title,
      (await runtime.collection("posts").list()).items.map(item => item.data.title).join(),
    ]
    const nitroApp = { fetch: async (_request: Request) => Response.json({ a: await read(content.tenant("a")), b: await read(content.tenant("b")), base: await read(content.base) }) }
    defineContentPreviewPlugin(content)(nitroApp)
    const frame = async (tenant: string | null) => {
      const url = `/blog/hello?${contentPreviewFrameParameter}`
      const { token } = await content.tenants.run(at(tenant, url), () => content.preview.sign({ collection: "posts", id: "hello" }))
      const request = new Request(at(tenant, url), {
        method: "POST",
        headers: { ...(tenant === null ? {} : { "x-site": tenant }), "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" },
        body: new URLSearchParams({ [contentPreviewFrameParameter]: JSON.stringify({ token, document: { collection: "posts", id: "hello", data: { title: "On screen" } } }) }),
      })
      return await (await content.tenants.run(request, () => nitroApp.fetch(request))).json()
    }
    const all = (title: string) => [title, title]

    expect(await frame("a")).toEqual({ a: all("On screen"), b: all("In b"), base: all("Base") })
    expect(await frame(null)).toEqual({ a: all("In a"), b: all("In b"), base: all("On screen") })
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

  it("fails top-level document calls outside a request with CONTENT_TENANT_REQUIRED, never falling back to the base", async () => {
    const content = await setup()
    expect(() => content.collection("posts")).toThrow(expect.objectContaining({ code: "CONTENT_TENANT_REQUIRED" }))
    await expect((async () => await content.publish())()).rejects.toMatchObject({ code: "CONTENT_TENANT_REQUIRED" })
    await expect((async () => await content.can({ action: "read" }))()).rejects.toMatchObject({ code: "CONTENT_TENANT_REQUIRED" })
    await expect((async () => await content.get("posts/hello"))()).rejects.toMatchObject({ code: "CONTENT_TENANT_REQUIRED" })

    expect((await content.base.collection("posts").get("hello"))?.data.title).toBe("Base")
    expect((await content.tenant("a").collection("posts").get("hello"))?.data.title).toBe("In a")
  })

  it("answers a request whose resolve returns an invalid tenant id with CONTENT_TENANT_ID_INVALID", async () => {
    const content = await setup()
    const response = await defineContentHandler(content).fetch(at("Not a tenant"))
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: "CONTENT_TENANT_ID_INVALID" })
    await expect(content.tenants.run(at("Not a tenant"), () => "ran")).rejects.toMatchObject({ code: "CONTENT_TENANT_ID_INVALID" })
  })

  it("asks authorize and authorizeDraftRender with the tenant of the request", async () => {
    const authorize = vi.fn<ContentAuthorize>(() => true)
    const authorizeDraftRender = vi.fn(() => true)
    const content = await setup({ authorize, authorizeDraftRender })

    expect((await defineContentHandler(content).fetch(at("b"))).status).toBe(200)
    expect(authorize).toHaveBeenLastCalledWith({ user: null, action: "read", tenant: "b" })
    expect(await content.tenants.run(at("a"), () => content.canRenderDraft({ user: null }))).toBe(true)
    expect(authorizeDraftRender).toHaveBeenLastCalledWith({ user: null, tenant: "a" })
  })

  it("keeps top-level calls on the base content when tenants has no resolve", async () => {
    const workspace = await historyWorkspace(cleanup)
    const content = defineContent({ workspace, tenants: true, collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) }, logger: false })
    cleanup.push(() => content.dispose())
    await content.collection("posts").save("hello", { data: { title: "Base" } })
    expect(await content.tenants.run(at("a"), async () => (await content.collection("posts").get("hello", { ref: "draft" }))?.data.title)).toBe("Base")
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
    const nitroApp = { fetch: async (_request: Request) => Response.json((await content.collection("posts").get("hello"))?.data.title) }
    defineContentTenantsPlugin(async () => content)(nitroApp)
    expect(await (await nitroApp.fetch(at("a"))).json()).toBe("In a")
    expect(await (await nitroApp.fetch(at(null))).json()).toBe("Base")
    const invalid = await nitroApp.fetch(at("Not a tenant"))
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toMatchObject({ code: "CONTENT_TENANT_ID_INVALID" })
  })

  it("serves the pages, SEO files, history, check, cache, and sources of the request's tenant", async () => {
    const content = await setup({ seo: { site: "https://site.test", sitemap: true, rss: true, llms: true } })
    await content.tenant("a").collection("posts").save("only-a", { data: { title: "Only in a" } })
    await content.tenant("a").collection("posts").save("hello", { data: { title: "In a again" } })
    await content.tenant("a").publish()
    const inA = <T>(callback: () => T) => content.tenants.run(at("a"), callback)
    const inBase = <T>(callback: () => T) => content.tenants.run(at(null), callback)

    expect(await inA(async () => await (await defineContentSitemapHandler(content).fetch(at("a", "/sitemap.xml"))).text())).toContain("/blog/only-a")
    expect(await inA(async () => await (await defineContentLlmsHandler(content).fetch(at("a", "/llms.txt"))).text())).toContain("Only in a")
    expect(await inA(() => content.rss())).toContain("Only in a")
    expect((await inA(() => content.pages())).map(page => page.title)).toContain("Only in a")
    expect((await inA(() => content.page("/blog/only-a")))?.content).toContain("Only in a")
    expect(await inA(() => content.markdown("/blog/hello.md"))).toContain("In a again")
    expect(await inA(() => content.hasMarkdown("/blog/only-a.md"))).toBe(true)
    expect(await inBase(() => content.hasMarkdown("/blog/only-a.md"))).toBe(false)
    expect((await inA(() => content.history("/blog/hello")))?.entries).toHaveLength(2)
    expect((await inBase(() => content.history("/blog/hello")))?.entries).toHaveLength(1)
    expect((await inA(() => content.check())).collections).toMatchObject([{ collection: "posts", documents: 2 }])

    expect(await inA(async () => {
      await content.list("posts")
      return await content.cache.keys("posts")
    })).not.toEqual([])
    expect(await inBase(() => content.cache.keys("posts"))).toEqual([])
    expect(await inA(() => content.getSource("posts"))).not.toBe(await inBase(() => content.getSource("posts")))

    for (const call of [() => content.sitemap(), () => content.rss(), () => content.llms(), () => content.pages(), () => content.page("/blog/hello"), () => content.markdown("/blog/hello.md"), () => content.hasMarkdown("/blog/hello.md"), () => content.history("/blog/hello"), () => content.check(), () => content.cache.keys()]) {
      await expect((async () => await call())()).rejects.toMatchObject({ code: "CONTENT_TENANT_REQUIRED" })
    }
    expect(() => content.getSource("posts")).toThrow(expect.objectContaining({ code: "CONTENT_TENANT_REQUIRED" }))
  })

  it("keeps the cache of each tenant apart on one shared driver, and the keys of the base content as they were", async () => {
    const driver = memory()
    const content = await setup({ cache: { driver } })
    const titles = (tenant: string | null) => content.tenants.run(at(tenant), async () => (await content.list("posts")).map(file => file.data.title))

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
    expect((await content.tenants.run(event, () => content.preview.sign({ collection: "posts", id: "hello" }))).token).toMatch(/^f1\./)
  })

  it("disposes the hubs of a tenant that leaves the runtime map, and of every open tenant on dispose", async () => {
    const content = await setup()
    const collectionOf = (tenant: string) => content.tenants.run(at(tenant), () => content.instances.find(instance => instance.name === "posts")!)
    const first = await collectionOf("t0")
    const held = content.tenant("t0")
    for (let index = 1; index <= 64; index++) await collectionOf(`t${index}`)

    expect(first.status).toBe("disposed")
    expect(await held.collection("posts").get("hello")).toBeNull()
    const open = await collectionOf("t64")
    expect(open.status).not.toBe("disposed")
    await content.dispose()
    expect(open.status).toBe("disposed")
  })
})
