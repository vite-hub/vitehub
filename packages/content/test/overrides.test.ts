import { createOperationRegistry } from "@vite-hub/internal/operations"
import { openWorkspaceFiles } from "@vite-hub/workspace/internal/files"
import { afterEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { createContentCollections } from "../src/collections-runtime.ts"
import { documents } from "../src/collections.ts"
import { defineContent, defineContentHandler } from "../src/index.ts"
import { contentOperations } from "../src/operations.ts"
import { historyWorkspace } from "./history-workspace.ts"

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

const page = (title: string, body = "") => `---\ntitle: ${title}\n---\n${body}`
const at = (tenant: string, path: string) => new Request(`https://${tenant}.test${path}`, { headers: { "x-site": tenant } })

function site(workspace: string, seed?: Record<string, string>) {
  const fields = { title: z.string(), summary: z.string().optional() }
  const content = defineContent({
    workspace,
    tenants: { resolve: ({ request }) => request.headers.get("x-site") },
    collections: {
      pages: documents({ path: "pages/*.md", fields, url: "/:id", tenants: "override" }),
      posts: documents({ path: "posts/*.md", fields }),
    },
    ...(seed ? { seed } : {}),
    logger: false,
  })
  cleanup.push(() => content.dispose())
  return content
}

async function setup() {
  const workspace = await historyWorkspace(cleanup)
  const content = site(workspace)
  const base = content.base.collection("pages")
  await base.save("about", { data: { title: "Base about" }, body: "From the base." })
  await base.save("contact", { data: { title: "Base contact" } })
  await content.base.collection("posts").save("news", { data: { title: "Base news" } })
  await content.base.publish()
  return { content, workspace }
}

describe("collections that each tenant overrides", { timeout: 30_000 }, () => {
  it("reports a tenant document as own before the base first publishes", async () => {
    const content = site(await historyWorkspace(cleanup))
    const pages = content.tenant("a").collection("pages")
    await pages.save("team", { data: { title: "Team" } })
    expect(await pages.status("team")).toMatchObject({ state: "draft", origin: "own" })
  })

  it("lists, gets, resolves, and searches the base documents in a tenant that never wrote them", async () => {
    const { content } = await setup()
    const a = content.tenant("a")
    const pages = a.collection("pages")

    expect((await pages.list()).items.map(item => [item.id, item.data.title])).toEqual([["about", "Base about"], ["contact", "Base contact"]])
    expect((await pages.list({ search: "contact" })).items.map(item => item.id)).toEqual(["contact"])
    expect(await pages.get("about")).toMatchObject({ data: { title: "Base about" }, body: "From the base." })
    expect(await pages.get("about", { ref: "draft" })).toMatchObject({ data: { title: "Base about" } })
    expect(await a.resolve("/about")).toEqual({ collection: "pages", id: "about" })
    expect(await pages.status("about")).toMatchObject({ state: "published", origin: "base" })
    expect((await a.collection("posts").list()).items).toEqual([])

    const response = await defineContentHandler(content).fetch(at("a", "/api/content/get/pages/about"))
    expect(await response.json()).toMatchObject({ data: { title: "Base about" } })
  })

  it("lets a tenant document at the same path win in that tenant only", async () => {
    const { content, workspace } = await setup()
    const a = content.tenant("a").collection("pages")
    const base = await a.get("about")
    await a.save("about", { data: { title: "About a" } }, { ifDigest: base!.digest })
    await a.save("team", { data: { title: "Team of a" } })
    await content.tenant("a").publish()

    expect((await a.get("about"))?.data.title).toBe("About a")
    expect((await a.list()).items.map(item => [item.id, item.data.title])).toEqual([["about", "About a"], ["contact", "Base contact"], ["team", "Team of a"]])
    expect(await a.status("about")).toMatchObject({ state: "published", origin: "override" })
    expect(await a.status("team")).toMatchObject({ origin: "own" })
    expect((await content.tenant("b").collection("pages").get("about"))?.data.title).toBe("Base about")
    expect((await content.base.collection("pages").get("about"))?.data.title).toBe("Base about")

    const history = openWorkspaceFiles(workspace as never, { mode: "write", partition: "a" }).history!
    const view = await history.open((await history.head({ ref: "draft" }))!.id)
    expect((await view.stat("pages/about.md")).metadata).toEqual({ base: base!.digest })

    await a.save("about", { data: { title: "About a, again" } })
    const again = await history.open((await history.head({ ref: "draft" }))!.id)
    expect((await again.stat("pages/about.md")).metadata).toEqual({ base: base!.digest })
  })

  it("shows a tenant the new base text after a base publish, for the documents it did not override", async () => {
    const { content } = await setup()
    const a = content.tenant("a").collection("pages")
    const handler = defineContentHandler(content)
    const title = async (path: string) => (await (await handler.fetch(at("a", path))).json() as { data: { title: string } }).data.title
    expect(await title("/api/content/get/pages/contact")).toBe("Base contact")
    await a.save("about", { data: { title: "About a" } })
    await content.tenant("a").publish()

    const base = content.base.collection("pages")
    await base.save("about", { data: { title: "Base about, new" } })
    await base.save("contact", { data: { title: "Base contact, new" } })
    await content.base.publish()

    expect((await a.get("contact"))?.data.title).toBe("Base contact, new")
    expect((await a.get("about"))?.data.title).toBe("About a")
    expect(await title("/api/content/get/pages/contact")).toBe("Base contact, new")
    expect(await title("/api/content/get/pages/about")).toBe("About a")
  })

  it("brings a changed seed file to the base on the next start, and to each tenant that did not override it", async () => {
    const workspace = await historyWorkspace(cleanup)
    const first = site(workspace, { "pages/about.md": page("Seed about"), "pages/contact.md": page("Seed contact"), "posts/news.md": page("Seed news") })
    await first.tenant("b").collection("pages").save("about", { data: { title: "About b" } })
    await first.tenant("b").publish()
    await first.base.collection("pages").save("contact", { data: { title: "Edited contact" } })
    await first.base.publish()

    const next = site(workspace, { "pages/about.md": page("Seed about, new"), "pages/contact.md": page("Seed contact, new"), "pages/faq.md": page("Seed faq"), "posts/news.md": page("Seed news, new") })
    const base = next.base.collection("pages")
    expect((await base.get("about"))?.data.title).toBe("Seed about, new")
    expect((await base.get("about", { ref: "draft" }))?.data.title).toBe("Seed about, new")
    expect((await base.get("faq"))?.data.title).toBe("Seed faq")
    expect((await base.get("contact"))?.data.title).toBe("Edited contact")
    expect((await next.base.collection("posts").get("news"))?.data.title).toBe("Seed news")
    expect((await next.tenant("a").collection("pages").get("about"))?.data.title).toBe("Seed about, new")
    expect((await next.tenant("b").collection("pages").get("about"))?.data.title).toBe("About b")
  })

  it("keeps the base digest of an override through a tenant publish", async () => {
    const { content, workspace } = await setup()
    const a = content.tenant("a").collection("pages")
    const base = await a.get("about")
    await a.save("about", { data: { title: "About a" } })
    await content.tenant("a").publish()

    const history = openWorkspaceFiles(workspace as never, { mode: "write", partition: "a" }).history!
    const view = await history.open((await history.head({ ref: "published" }))!.id)
    expect((await view.stat("pages/about.md")).metadata).toEqual({ base: base!.digest })
  })

  it("hides a base document in one tenant, through a publish, and reverts the hide", async () => {
    const { content } = await setup()
    const a = content.tenant("a").collection("pages")
    const base = await a.get("about")
    await expect(a.remove("about", { ifPublishedDigest: null })).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT" })
    await a.remove("about", { ifPublishedDigest: base!.digest })

    expect(await a.get("about", { ref: "draft" })).toBeNull()
    expect(await a.status("about")).toMatchObject({ state: "deleted", hidden: true, origin: "base" })
    await content.tenant("a").publish()

    expect(await a.get("about")).toBeNull()
    expect((await a.list()).items.map(item => item.id)).toEqual(["contact"])
    expect(await content.tenant("a").resolve("/about")).toBeNull()
    expect(await a.status("about")).toMatchObject({ state: "published", hidden: true, draft: null, published: null })
    expect((await a.status()).map(status => [status.id, status.hidden ?? false])).toEqual([["about", true], ["contact", false]])
    await expect(a.remove("about")).rejects.toMatchObject({ code: "CONTENT_NOT_FOUND" })
    expect((await content.tenant("b").collection("pages").get("about"))?.data.title).toBe("Base about")
    expect((await content.base.collection("pages").get("about"))?.data.title).toBe("Base about")

    expect(await a.revert("about", { ifPublishedDigest: null })).toMatchObject({ id: "about", data: { title: "Base about" } })
    expect(await a.get("about", { ref: "draft" })).toMatchObject({ data: { title: "Base about" } })
    await content.tenant("a").publish()
    expect((await a.get("about"))?.data.title).toBe("Base about")
    expect(await a.status("about")).toMatchObject({ state: "published", hidden: false, origin: "base" })
  })

  it("reverts an override to the base document", async () => {
    const { content } = await setup()
    const a = content.tenant("a").collection("pages")
    await a.save("about", { data: { title: "About a" } })
    await content.tenant("a").publish()

    const reverted = await a.revert("about")
    const tenant = content.tenant("a")
    await expect(tenant.publish({ expect: [{ collection: "pages", id: "about", digest: null }] })).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT" })
    await tenant.publish({ expect: [{ collection: "pages", id: "about", digest: reverted.digest }] })
    expect((await a.get("about"))?.data.title).toBe("Base about")
    expect(await a.status("about")).toMatchObject({ origin: "base" })
  })

  it("reviews and publishes a revert when the base matches the published override", async () => {
    const { content } = await setup()
    const tenant = content.tenant("a")
    const pages = tenant.collection("pages")
    const base = content.base.collection("pages")
    const input = { data: { title: "Same" } }
    await pages.save("about", input)
    await tenant.publish()
    await base.save("about", input)
    await content.base.publish()

    const { digest } = await pages.revert("about")
    expect(await pages.status("about")).toMatchObject({ state: "changed", draft: digest, published: digest })
    vi.stubGlobal(Symbol.for("vitehub.content.module"), async () => ({ default: { ...tenant, sitemap: content.sitemap } }))
    cleanup.push(() => { vi.unstubAllGlobals() })
    const registry = createOperationRegistry([{ operations: contentOperations }])
    const preview = () => registry.call("content.publish", { dryRun: true }, { app: { access: { mode: "local", sections: "all" }, development: true, user: null, surface: "cli" }, caller: "http" })
    expect(await preview()).toMatchObject({ ok: true, output: { documents: [{ id: "about", change: "update", digest }] } })
    await tenant.publish({ expect: [{ collection: "pages", id: "about", digest }] })
    expect(await preview()).toMatchObject({ ok: true, output: { documents: [] } })
    await base.save("about", { data: { title: "Next" } })
    await content.base.publish()
    expect((await pages.get("about"))?.data.title).toBe("Next")
  })

  it("rebases an override on a changed base, field by field", async () => {
    const { content } = await setup()
    const a = content.tenant("a").collection("pages")
    const started = await a.get("about")
    await a.save("about", { data: { title: "About a" }, body: "From the base." })
    expect((await a.status("about"))?.base).toEqual({ digest: started!.digest, changed: false })

    const base = content.base.collection("pages")
    await base.save("about", { data: { title: "Base about", summary: "New summary" }, body: "From the base, edited." })
    await content.base.publish()
    const next = await base.get("about")
    expect((await a.get("about", { ref: "draft" }))?.data.title).toBe("About a")
    expect((await a.status("about"))?.base).toEqual({ digest: started!.digest, changed: true })

    const rebased = await a.rebase("about")
    expect(rebased).toMatchObject({ document: { data: { title: "About a", summary: "New summary" }, body: "From the base, edited." } })
    expect(await a.get("about", { ref: "draft" })).toMatchObject({ data: { title: "About a", summary: "New summary" } })
    expect((await a.status("about"))?.base).toEqual({ digest: next!.digest, changed: false })
  })

  it("returns the conflicts of a rebase without writing", async () => {
    const { content } = await setup()
    const a = content.tenant("a").collection("pages")
    const saved = await a.save("about", { data: { title: "About a" } })
    await content.base.collection("pages").save("about", { data: { title: "Base about, new" } })
    await content.base.publish()

    const next = await content.base.collection("pages").get("about")
    expect(await a.rebase("about")).toEqual({ conflicts: [{ field: "title" }], base: next!.digest })
    expect((await a.get("about", { ref: "draft" }))?.digest).toBe(saved.digest)
    expect((await a.status("about"))?.base?.changed).toBe(true)
  })

  it("keeps a resolved conflict resolved, and refuses a resolution of an older base", async () => {
    const { content } = await setup()
    const a = content.tenant("a").collection("pages")
    const base = content.base.collection("pages")
    const input = { data: { title: "About a" }, body: "From the base." }
    await a.save("about", input)
    await content.tenant("a").publish()
    await base.save("about", { data: { title: "Base about, new" }, body: "From the base." })
    await content.base.publish()
    const reviewed = await a.rebase("about")
    if (!("conflicts" in reviewed)) throw new Error("expected a conflict")

    await base.save("about", { data: { title: "Base about, newer" }, body: "From the base." })
    await content.base.publish()
    await expect(a.save("about", input, { ifBaseDigest: reviewed.base })).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT" })

    const next = await a.rebase("about")
    if (!("conflicts" in next)) throw new Error("expected a conflict")
    await a.save("about", input, { ifBaseDigest: next.base })
    expect(await a.status("about")).toMatchObject({ state: "changed", base: { digest: next.base, changed: false } })

    await base.save("about", { data: { title: "Base about, newer", summary: "New summary" }, body: "From the base." })
    await content.base.publish()
    expect(await a.rebase("about")).toMatchObject({ document: { data: { title: "About a", summary: "New summary" } } })
  })

  it("restores an override with the base it started from, so a rebase still brings the base change", async () => {
    const { content } = await setup()
    const a = content.tenant("a").collection("pages")
    const old = await a.save("about", { data: { title: "About a" }, body: "From the base." })
    await content.base.collection("pages").save("about", { data: { title: "Base about", summary: "New summary" }, body: "From the base." })
    await content.base.publish()
    await a.rebase("about")

    await a.restore("about", old.revision)
    expect((await a.status("about"))?.base?.changed).toBe(true)
    expect(await a.rebase("about")).toMatchObject({ document: { data: { title: "About a", summary: "New summary" } } })
  })

  it("reports every difference as a conflict when the base history lost the version an override started from", async () => {
    const { content, workspace } = await setup()
    const a = content.tenant("a").collection("pages")
    await a.save("about", { data: { title: "Base about", summary: "Gone from the base" }, body: "From the base." })
    const history = openWorkspaceFiles(workspace as never, { mode: "write", partition: "a" }).history!
    const head = (await history.head({ ref: "draft" }))!.id
    const text = await (await history.open(head)).readFile("pages/about.md")
    await history.commit({ ref: "draft", ifHead: head, changes: { put: { "pages/about.md": { content: text, metadata: { base: `sha256-${"0".repeat(64)}` } } } } })

    expect(await a.rebase("about")).toMatchObject({ conflicts: [{ field: "summary" }] })
  })

  it("forgets a hide while the base has no such document, and hides it again if the base brings it back", async () => {
    const { content } = await setup()
    const a = content.tenant("a").collection("pages")
    const base = content.base.collection("pages")
    await a.remove("about")
    await content.tenant("a").publish()
    await base.remove("about")
    await content.base.publish()

    expect(await a.status("about")).toBeNull()
    expect((await a.status()).map(status => status.id)).toEqual(["contact"])

    await base.save("about", { data: { title: "Base about, back" } })
    await content.base.publish()
    expect(await a.get("about")).toBeNull()
    expect(await a.status("about")).toMatchObject({ hidden: true })
    expect((await a.revert("about")).data.title).toBe("Base about, back")
  })

  it("gives a hidden document no draft digest", async () => {
    const { content, workspace } = await setup()
    const collections = { pages: documents({ path: "pages/*.md", fields: { title: z.string() }, tenants: "override" }) }
    const base = createContentCollections({ collections, workspace })
    const tenant = createContentCollections({ collections, workspace, tenant: "a", base: base.base })
    const contact = await content.base.collection("pages").get("contact")
    expect(await tenant.documentDraftDigest("pages", "contact")).toBe(contact!.digest)

    await tenant.collection("pages").remove("contact")
    expect(await tenant.documentDraftDigest("pages", "contact")).toBeNull()
    expect(await tenant.draftDigest("pages", "contact")).toBeNull()
  })

  it("refuses to revert or rebase a document the base does not have", async () => {
    const { content } = await setup()
    const a = content.tenant("a").collection("pages")
    await a.save("team", { data: { title: "Team of a" } })
    await expect(a.revert("team")).rejects.toMatchObject({ code: "CONTENT_OVERRIDE_BASE_MISSING" })
    await expect(a.rebase("team")).rejects.toMatchObject({ code: "CONTENT_OVERRIDE_BASE_MISSING" })
  })

  it("answers a clear error when a tenant rebases a document it hides", async () => {
    const { content } = await setup()
    const a = content.tenant("a").collection("pages")
    await a.remove("about")
    await expect(a.rebase("about")).rejects.toMatchObject({ code: "CONTENT_OVERRIDE_HIDDEN" })
  })

  it("hides a base document that the tenant overrode, and drops the override", async () => {
    const { content } = await setup()
    const a = content.tenant("a").collection("pages")
    await a.save("about", { data: { title: "About a" } })
    await content.tenant("a").publish()

    await a.remove("about")
    expect(await a.status("about")).toMatchObject({ state: "deleted", hidden: true, origin: "override" })
    await content.tenant("a").publish()
    expect(await a.get("about")).toBeNull()
    expect(await a.status("about")).toMatchObject({ hidden: true, origin: "base" })
    await a.revert("about")
    expect((await a.get("about", { ref: "draft" }))?.data.title).toBe("Base about")
  })

  it("only opens published base revisions in tenant keys, including on a cold read", async () => {
    const { content } = await setup()
    const published = await content.base.head("published")
    const draft = await content.base.collection("pages").save("about", { data: { title: "Private draft" } })
    const pages = content.tenant("a").collection("pages")
    await expect(pages.get("about", { revision: `+${draft.revision}` })).rejects.toMatchObject({ code: "CONTENT_BASE_REVISION_UNKNOWN" })
    await content.base.publish()
    await expect(pages.get("about", { revision: `+${published}` })).resolves.toMatchObject({ data: { title: "Base about" } })
  })

  it("checks, heads, and reads by revision the base documents in a tenant that never wrote them", async () => {
    const { content } = await setup()
    const a = content.tenant("a")
    const head = await a.head("published")
    expect(head).not.toBeNull()
    expect((await a.collection("pages").list({ revision: head! })).items.map(item => item.id)).toEqual(["about", "contact"])

    const checked = await content.tenants.run(at("a", "/"), () => content.check())
    expect(checked.collections).toEqual([
      { collection: "pages", ref: "published", revision: head, documents: 2 },
      { collection: "posts", ref: "published", revision: head, documents: 0 },
    ])

    await content.base.collection("pages").save("contact", { data: { title: "Base contact, new" } })
    await content.base.publish()
    expect(await a.head("published")).not.toBe(head)
  })

  it("publishes a tenant with ifHead from its own head(), and refuses it after the tenant or the base published", async () => {
    const { content } = await setup()
    const a = content.tenant("a")
    const save = async (runtime: typeof a, title: string) => await runtime.collection("pages").save("about", { data: { title } })
    const inherited = await a.head("published")
    await save(a, "First")
    await a.publish({ ifHead: inherited })
    const reviewed = await a.head("published")
    await save(a, "Second")
    await expect(a.publish({ ifHead: inherited })).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT", details: { actual: reviewed, expected: inherited, ref: "published" } })
    await save(content.base, "New base")
    await content.base.publish()
    await expect(a.publish({ ifHead: reviewed })).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT" })
    await a.publish({ ifHead: await a.head("published") })
    expect((await a.collection("pages").get("about"))?.data.title).toBe("Second")
  })

  it("drops a seed file deleted from the repository from the base on the next start, unless an editor changed it", async () => {
    const workspace = await historyWorkspace(cleanup)
    const first = site(workspace, { "pages/about.md": page("Seed about"), "pages/contact.md": page("Seed contact"), "pages/faq.md": page("Seed faq"), "posts/news.md": page("Seed news") })
    await first.base.collection("pages").save("contact", { data: { title: "Edited contact" } })
    await first.base.publish()
    expect((await first.tenant("a").collection("pages").get("faq"))?.data.title).toBe("Seed faq")

    const next = site(workspace, { "pages/about.md": page("Seed about") })
    const base = next.base.collection("pages")
    expect(await base.get("faq")).toBeNull()
    expect(await base.get("faq", { ref: "draft" })).toBeNull()
    expect((await base.get("contact"))?.data.title).toBe("Edited contact")
    expect((await next.base.collection("posts").get("news"))?.data.title).toBe("Seed news")
    expect((await next.tenant("a").collection("pages").list()).items.map(item => item.id)).toEqual(["about", "contact"])
  })

  it("removes the last seed file only when the next start supplies an empty seed", async () => {
    const workspace = await historyWorkspace(cleanup)
    const first = site(workspace, { "pages/about.md": page("Seed about") })
    expect((await first.base.collection("pages").get("about"))?.data.title).toBe("Seed about")
    expect((await site(workspace).base.collection("pages").get("about"))?.data.title).toBe("Seed about")
    expect(await site(workspace, {}).base.collection("pages").get("about")).toBeNull()
  })

  it("needs tenants in defineContent", () => {
    expect(() => defineContent({
      collections: { pages: documents({ path: "pages/*.md", fields: { title: z.string() }, tenants: "override" }) },
    })).toThrow(expect.objectContaining({ code: "CONTENT_OVERRIDES_TENANTS_REQUIRED" }))
  })
})
