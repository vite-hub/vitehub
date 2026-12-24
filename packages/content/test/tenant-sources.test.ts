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
import { defineContent, registerContentKV } from "../src/index.ts"
import { contentTenantRequests } from "../src/tenant-request.ts"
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

async function setup() {
  const content = defineContent({
    access: "public",
    workspace: await historyWorkspace(cleanup),
    tenants: { resolve: ({ request }) => request.headers.get("x-site") },
    sources: { docs: github({ repo: "acme/docs", ref: "main" }) },
    previews: true,
    collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) },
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
    const titles = (tenant: string | null) => contentTenantRequests(content).run(at(tenant, "/tree/main/-/guide"), async () => {
      const response = await content.sources.route(at(tenant, "/tree/main/-/guide"), async (request) => {
        const site = await content.forRequest(request)
        const posts = site.instances.find(instance => instance.name === "posts")!
        return Response.json({ list: (await site.list("posts")).map(file => file.data.title), instances: (await posts.list()).map(file => file.data.title) })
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
    const { token } = await contentTenantRequests(content).run(at("a", "/"), () => content.sources.sign("main", "docs"))
    expect(token).toMatch(/^r1\./)
  })
})
