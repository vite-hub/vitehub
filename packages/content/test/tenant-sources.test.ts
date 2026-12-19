import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { kv } from "@vite-hub/kv"
import { enableViteHubTestMode } from "@vite-hub/runtime/internal/test-mode-setup"
import { github } from "@vite-hub/source"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { createFakeGitHub } from "../../workspace/test/fake-github.ts"
import { documents } from "../src/collections.ts"
import { defineContent, defineContentChangesHandler, defineContentLlmsHandler, defineContentRobotsHandler, defineContentSitemapHandler, registerContentKV } from "../src/index.ts"
import { historyWorkspace } from "./history-workspace.ts"

const cleanup: Array<() => Promise<void> | void> = []

beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-content-tenant-sources-"))
  enableViteHubTestMode({ root })
  cleanup.push(async () => {
    await enableViteHubTestMode({ root }).reset()
    Reflect.deleteProperty(globalThis, Symbol.for("vitehub.test"))
    await rm(root, { recursive: true, force: true })
  })
  const fake = createFakeGitHub({ owner: "acme", repo: "docs" })
  fake.commit("main", { "guide.md": "---\ntitle: Guide\n---\nGuide\n" })
  vi.stubGlobal("fetch", vi.fn(fake.fetch))
  vi.stubEnv("VITEHUB_GITHUB_TOKEN", "token")
  vi.stubEnv("FORGES_GITHUB_TOKEN", "")
  vi.stubEnv("VITEHUB_CONTENT_KEY", "11".repeat(32))
  vi.spyOn(console, "warn").mockImplementation(() => {})
  registerContentKV(kv)
  cleanup.push(() => registerContentKV(undefined))
})

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

const at = (tenant: string | null, path: string) => new Request(`https://${tenant ?? "base"}.test${path}`, { headers: tenant === null ? {} : { "x-site": tenant } })

async function setup(seo?: { sitemap: true, robots: true, llms: true }) {
  const content = defineContent({
    access: "public",
    workspace: await historyWorkspace(cleanup),
    tenants: { resolve: ({ request }) => request.headers.get("x-site") },
    sources: { docs: github({ repo: "acme/docs", ref: "main" }) },
    previews: true,
    collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() }, url: "/blog/:id" }) },
    ...seo ? { seo } : {},
    logger: false,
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

describe("github() refs in the tenant of a request", { timeout: 30_000 }, () => {
  it("reads the collections of the request's tenant inside a preview route", async () => {
    const content = await setup()
    const titles = (tenant: string | null) => content.tenants.run(at(tenant, "/tree/main/-/guide"), async () => {
      const response = await content.sources.route(at(tenant, "/tree/main/-/guide"), async () => {
        const posts = content.instances.find(instance => instance.name === "posts")!
        return Response.json({ list: (await content.list("posts")).map(file => file.data.title), instances: (await posts.list()).map(file => file.data.title) })
      })
      return await response.json()
    })

    expect(await titles("a")).toEqual({ list: ["In a"], instances: ["In a"] })
    expect(await titles("b")).toEqual({ list: ["In b"], instances: ["In b"] })
    expect(await titles(null)).toEqual({ list: ["Base"], instances: ["Base"] })
  })

  it("fails link signing and preview routes outside a request with CONTENT_TENANT_REQUIRED", async () => {
    const content = await setup()
    await expect(content.sources.sign("main", "docs")).rejects.toMatchObject({ code: "CONTENT_TENANT_REQUIRED" })
    await expect(content.sources.route(at("a", "/tree/main/-/guide"), () => new Response("ok"))).rejects.toMatchObject({ code: "CONTENT_TENANT_REQUIRED" })
    const { token } = await content.tenants.run(at("a", "/"), () => content.sources.sign("main", "docs"))
    expect(token).toMatch(/^r1\./)
  })
})

describe("SEO files and changes of the request's tenant", { timeout: 30_000 }, () => {
  it("lists only the published documents of the host's tenant in sitemap.xml and llms.txt", async () => {
    const content = await setup({ sitemap: true, robots: true, llms: true })
    await content.tenant("a").collection("posts").save("only-a", { data: { title: "Only in a" } })
    await content.tenant("a").publish()
    const sitemap = async (tenant: string | null) => await (await defineContentSitemapHandler(content).fetch(at(tenant, "/sitemap.xml"))).text()
    const llms = async (tenant: string | null) => await (await defineContentLlmsHandler(content).fetch(at(tenant, "/llms.txt"))).text()

    expect(await sitemap("a")).toContain("<loc>https://a.test/blog/only-a</loc>")
    expect(await sitemap("a")).toContain("<loc>https://a.test/blog/hello</loc>")
    expect(await sitemap("b")).toContain("<loc>https://b.test/blog/hello</loc>")
    expect(await sitemap("b")).not.toContain("only-a")
    expect(await sitemap(null)).not.toContain("only-a")
    expect(await llms("a")).toContain("Only in a")
    expect(await llms("b")).toContain("In b")
    expect(await llms("b")).not.toMatch(/In a|Only in a/)
    expect(await (await defineContentRobotsHandler(content).fetch(at("a", "/robots.txt"))).text()).toContain("Sitemap: https://a.test/sitemap.xml")
  })

  it("lists base documents in a tenant's sitemap.xml unless the tenant hides them", async () => {
    const content = defineContent({
      access: "public",
      workspace: await historyWorkspace(cleanup),
      tenants: { resolve: ({ request }) => request.headers.get("x-site") },
      collections: { pages: documents({ path: "pages/*.md", fields: { title: z.string() }, url: "/p/:id", tenants: "override" }) },
      seo: { sitemap: true, robots: true, llms: true },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    for (const id of ["about", "contact"]) await content.base.collection("pages").save(id, { data: { title: `Base ${id}` } })
    await content.base.publish()
    const a = content.tenant("a").collection("pages")
    const contact = await a.raw("contact", { ref: "draft" })
    await a.remove("contact", { ifDigest: contact!.digest })
    await a.save("team", { data: { title: "Team of a" } })
    await content.tenant("a").publish()
    const sitemap = async (tenant: string) => await (await defineContentSitemapHandler(content).fetch(at(tenant, "/sitemap.xml"))).text()
    const llms = async (tenant: string) => await (await defineContentLlmsHandler(content).fetch(at(tenant, "/llms.txt"))).text()

    expect(await sitemap("a")).toContain("<loc>https://a.test/p/about</loc>")
    expect(await sitemap("a")).toContain("<loc>https://a.test/p/team</loc>")
    expect(await sitemap("a")).not.toContain("/p/contact")
    expect(await llms("a")).not.toContain("Base contact")
    expect(await sitemap("b")).toContain("<loc>https://b.test/p/contact</loc>")
    expect(await sitemap("b")).not.toContain("/p/team")
  })

  it("tells a change stream of one host to read again when its tenant publishes, and not when another tenant does", async () => {
    const content = await setup()
    const response = await defineContentChangesHandler(content).fetch(at("a", "/api/content/_changes"))
    const reader = response.body!.getReader()
    let pending = reader.read()
    const next = async () => {
      const chunk = await Promise.race([pending, new Promise<null>(resolve => setTimeout(resolve, 300, null))])
      if (chunk === null) return null
      pending = reader.read()
      return new TextDecoder().decode(chunk.value)
    }
    const publish = async (tenant: string, title: string) => {
      await content.tenant(tenant).collection("posts").save("hello", { data: { title } })
      await content.tenant(tenant).publish()
    }

    expect(await next()).toBe("data: refresh\n\n")
    await publish("b", "In b again")
    expect(await next()).toBeNull()
    await publish("a", "In a again")
    expect(await next()).toBe("data: refresh\n\n")
    await reader.cancel()
  })
  it("tells a change stream of a tenant to read again when the base publishes a document that the tenant reads", async () => {
    const content = defineContent({
      access: "public",
      workspace: await historyWorkspace(cleanup),
      tenants: { resolve: ({ request }) => request.headers.get("x-site") },
      collections: { pages: documents({ path: "pages/*.md", fields: { title: z.string() }, url: "/p/:id", tenants: "override" }) },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    await content.base.collection("pages").save("about", { data: { title: "Base about" } })
    await content.base.publish()
    const response = await defineContentChangesHandler(content).fetch(at("a", "/api/content/_changes"))
    const reader = response.body!.getReader()
    let pending = reader.read()
    const next = async () => {
      const chunk = await Promise.race([pending, new Promise<null>(resolve => setTimeout(resolve, 300, null))])
      if (chunk === null) return null
      pending = reader.read()
      return new TextDecoder().decode(chunk.value)
    }

    expect(await next()).toBe("data: refresh\n\n")
    await content.base.collection("pages").save("about", { data: { title: "Base about, new" } })
    await content.base.publish()
    expect(await next()).toBe("data: refresh\n\n")
    await reader.cancel()
  })
})
