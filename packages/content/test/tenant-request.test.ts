import { afterEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { documents } from "../src/collections.ts"
import { defineContent, defineContentHandler } from "../src/index.ts"
import { contentRefGrant, signContentRefToken } from "../src/preview.ts"
import { defineContentTenantsPlugin } from "../src/tenant-plugin.ts"
import { historyWorkspace } from "./history-workspace.ts"

import type { ContentAuthorize } from "../src/index.ts"

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

const site = (request: Request) => request.headers.get("x-site")
const at = (tenant: string | null, path = "/api/content/get/posts/hello", cookie?: string) => new Request(`https://${(tenant ?? "base").replaceAll(" ", "-").toLowerCase()}.test${path}`, {
  headers: { ...(tenant === null ? {} : { "x-site": tenant }), ...(cookie ? { cookie } : {}) },
})

async function setup(options: { authorize?: ContentAuthorize, authorizeDraftRender?: (caller: { tenant: string | null }) => boolean } = {}) {
  const workspace = await historyWorkspace(cleanup)
  const content = defineContent({
    workspace,
    tenants: { resolve: ({ request }) => site(request) },
    collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) },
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

  it("reads the draft of the tenant whose preview grant the request carries, and refuses it on another tenant", async () => {
    const content = await setup()
    await content.tenant("a").collection("posts").save("hello", { data: { title: "Draft in a" } })
    const handler = defineContentHandler(content)
    const cookie = await previewCookie(content, "a")

    expect((await (await handler.fetch(at("a", undefined, cookie))).json() as { data: { title: string } }).data.title).toBe("Draft in a")
    const refused = await handler.fetch(at("b", undefined, cookie))
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ code: "CONTENT_TENANT_MISMATCH" })
    expect((await handler.fetch(at(null, undefined, cookie))).status).toBe(403)
    expect((await handler.fetch(at("a", undefined, await previewCookie(content, null)))).status).toBe(403)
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
})
