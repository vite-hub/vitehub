import { createOperationRegistry } from "@vite-hub/internal/operations"
import { ViteHubError } from "@vite-hub/runtime"
import { afterEach, expect, it, vi } from "vitest"
import { z } from "zod"

import { documents, singleton } from "../src/collections.ts"
import { defineContent } from "../src/index.ts"
import { contentOperations } from "../src/operations.ts"
import { historyWorkspace } from "./history-workspace.ts"

import type { ContentAuthorize } from "../src/index.ts"

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  vi.unstubAllGlobals()
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

it("passes the invoking Actor unchanged to the Content policy", async () => {
  const actor = { id: "editor", meta: { team: "docs" } }
  const editors = new WeakSet<object>([actor])
  const workspace = await historyWorkspace(cleanup)
  const content = defineContent({
    authorize: ({ actor }) => actor !== undefined && editors.has(actor),
    workspace,
    collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  vi.stubGlobal(Symbol.for("vitehub.content.module"), async () => ({ default: content }))

  const registry = createOperationRegistry([{ operations: contentOperations }])
  const result = await registry.call("content.collections", {}, { app: { access: { mode: "agent", sections: "all" }, actor, user: null }, caller: "agent" })
  expect(result).toMatchObject({ ok: true, output: { collections: [{ name: "posts" }] } })
})

it("keeps rename history, status and restore within the caller's document access", async () => {
  let allowed = "before"
  const content = defineContent({
    workspace: await historyWorkspace(cleanup),
    authorize: ({ action, id }) => action === "publish" || id === undefined || id === allowed,
    collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  vi.stubGlobal(Symbol.for("vitehub.content.module"), async () => ({ default: content }))
  const posts = content.collection("posts")
  const before = await posts.save("before", { data: { title: "First" } }, { message: "First save" })
  await content.publish()
  await posts.rename("before", "after")
  await posts.save("after", { data: { title: "Second" } }, { message: "Second save" })
  const registry = createOperationRegistry([{ operations: contentOperations }])
  const run = (name: string, input: object) => registry.call(`content.${name}`, input, { app: { access: { mode: "user", sections: "all" }, user: null }, caller: "mcp" })

  const collection = "posts"
  const oldHistory = await run("revisions", { collection, id: "before" })
  expect(oldHistory).toMatchObject({ ok: true, output: { revisions: [{ message: "First save" }] } })
  expect(JSON.stringify(await run("status", { collection, id: "before" }))).not.toContain("renamedTo")
  expect(await run("publish", { dryRun: true })).toMatchObject({ ok: true, output: { documents: [{ id: "before", change: "delete" }] } })

  allowed = "after"
  const after = await run("revisions", { collection, id: "after", limit: 1 })
  expect(after).toMatchObject({ ok: true, output: { revisions: [{ message: "Second save" }], cursor: expect.any(String) } })
  const page = await content.revisions("posts", "after", { limit: 1 })
  expect(await run("revisions", { collection, id: "after", cursor: page.cursor })).toMatchObject({ ok: true, output: { revisions: [] } })
  expect(JSON.stringify(await run("show", { collection, id: "after" }))).not.toContain("renamedFrom")
  const plan = await run("publish", { dryRun: true })
  expect(plan).toMatchObject({ ok: true, output: { documents: [{ id: "after", change: "add" }] } })
  expect(JSON.stringify(plan)).not.toContain("renamedFrom")
  expect(await run("restore", { collection, id: "after", revision: before.revision })).toMatchObject({ failure: { code: "CONTENT_NOT_FOUND" }, ok: false })
  const published = await run("publish", { expect: [
    { collection, id: "before", digest: null },
    { collection, id: "after", digest: (await posts.status("after"))?.draft },
  ] })
  expect(published).toMatchObject({ ok: true, output: { revision: { id: expect.any(String) } } })
  expect(JSON.stringify(published)).not.toContain("renamedFrom")
})

it("plans and pins localized rename pairs by locale", async () => {
  const content = defineContent({
    workspace: await historyWorkspace(cleanup),
    collections: { posts: documents({ path: "posts/{locale}/*.md", fields: { title: z.string() }, locales: ["en", "es"] }) },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  vi.stubGlobal(Symbol.for("vitehub.content.module"), async () => ({ default: content }))
  const posts = content.collection("posts")
  const english = await posts.save("before", { data: { title: "Hello" } })
  const spanish = await posts.save("before", { data: { title: "Hola" } }, { locale: "es" })
  await content.publish()
  await posts.rename("before", "after")
  const moved = await posts.get("after", { ref: "draft", locale: "es" })
  expect(moved?.digest).not.toBe(spanish.digest)
  const registry = createOperationRegistry([{ operations: contentOperations }])
  const run = (input: object) => registry.call("content.publish", input, { app: { access: { mode: "local", sections: "all" }, development: true, user: null, surface: "cli" }, caller: "http" })

  const partial = await run({ collection: "posts", ids: ["after"], dryRun: true })
  expect(partial).toMatchObject({ ok: true, output: { documents: [{ id: "after", locale: "en" }, { id: "after", locale: "es" }] } })
  expect(JSON.stringify(partial)).not.toContain("renamedFrom")
  expect(await run({ collection: "posts", dryRun: true, sourceOnly: true })).toMatchObject({ ok: true, output: { documents: [{ id: "after", locale: "en", renamedFrom: "before" }, { id: "before", locale: "en" }] } })
  const plan = await run({ collection: "posts", dryRun: true })
  expect(plan).toMatchObject({ ok: true, output: { documents: [
    { id: "after", locale: "en", renamedFrom: "before", digest: english.digest }, { id: "before", locale: "en", digest: null },
    { id: "after", locale: "es", renamedFrom: "before", digest: moved?.digest }, { id: "before", locale: "es", digest: null },
  ] } })
  const expectDraft = (id: string, locale: string, digest: string | null) => ({ collection: "posts", id, locale, digest })
  const crossLocale = await run({ expect: [expectDraft("after", "en", english.digest), expectDraft("before", "es", null)] })
  expect(crossLocale).toMatchObject({ ok: true })
  expect(JSON.stringify(crossLocale)).not.toContain("renamedFrom")
  expect(await run({ expect: [expectDraft("before", "en", null), expectDraft("after", "es", moved!.digest)] })).toMatchObject({ ok: true })
  expect(await posts.get("before", { locale: "es" })).toBeNull()
  expect(await posts.get("after", { locale: "es" })).toMatchObject({ path: "posts/es/after.md", data: { title: "Hola" } })
})

it.each([[undefined, 409], [412, 412]])("reports a custom Store conflict with status %s as %s", async (status, expected) => {
  const conflict = new ViteHubError("WORKSPACE_CONFLICT", "Another publish moved the head.")
  if (status !== undefined) Object.assign(conflict, { status })
  const workspace = await historyWorkspace(cleanup, {
    wrap(store) {
      const history = store.history!
      const commit = history.commit.bind(history)
      history.commit = async (input) => {
        if (input.ref === "published") throw conflict
        return await commit(input)
      }
    },
  })
  const content = defineContent({
    workspace,
    collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  const { digest } = await content.collection("posts").save("hello", { data: { title: "Hello" }, body: "Hello" })
  vi.stubGlobal(Symbol.for("vitehub.content.module"), async () => ({ default: content }))

  const registry = createOperationRegistry([{ operations: contentOperations }])
  const result = await registry.call("content.publish", { expect: [{ collection: "posts", id: "hello", digest }] }, { app: { access: { mode: "local", sections: "all" }, development: true, user: null, surface: "cli" }, caller: "http" })
  expect(result).toMatchObject({ failure: { code: "WORKSPACE_CONFLICT", status: expected }, ok: false })
})

it("reads the schema of a collection only with draft read access", async () => {
  const workspace = await historyWorkspace(cleanup)
  const content = defineContent({
    workspace,
    authorize: ({ actor, action }) => actor?.id === "reviewer" && action === "read-draft",
    collections: {
      posts: documents({
        path: "posts/*.md",
        url: "/blog/:id",
        fields: { title: z.string().describe("The headline") },
        components: { note: { template: "## Route", props: { icon: { type: "image", store: "media" } } } },
      }),
    },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
  cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
  const registry = createOperationRegistry([{ operations: contentOperations }])
  const context = { app: { access: { mode: "local", sections: "all" }, development: true, user: null, surface: "cli" }, caller: "http" } as const

  await expect(registry.call("content.schema", { collection: "posts" }, context)).resolves.toMatchObject({
    ok: true,
    output: { name: "posts", url: "/blog/:id", fields: [{ name: "title", type: "string", required: true, description: "The headline" }] },
  })
  await expect(registry.call("content.schema", { collection: "posts" }, { ...context, app: { ...context.app, access: { mode: "user", sections: "all" }, development: false } })).resolves.toMatchObject({ failure: { status: 403 }, ok: false })
  const mcp = { app: { access: { mode: "user", sections: "all" }, development: false, user: null }, caller: "mcp" } as const
  await expect(registry.call("content.schema", { collection: "posts" }, mcp)).resolves.toMatchObject({ ok: false, failure: { status: 403 } })
  await expect(registry.call("content.schema", { collection: "posts" }, { ...mcp, app: { ...mcp.app, actor: { id: "reviewer" } } })).resolves.toMatchObject({
    ok: true,
    output: { components: { note: { kind: "block", template: "## Route", props: { icon: { type: "image", store: "media" } } } } },
  })
})

it("requires draft read access to the singleton document before returning its schema", async () => {
  let canReadDocument = false
  const content = defineContent({
    workspace: await historyWorkspace(cleanup),
    authorize: ({ action, id }) => action === "read-draft" && (id === undefined || (id === "settings" && canReadDocument)),
    collections: { settings: singleton({ path: "settings.json", fields: { title: z.string() } }) },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
  cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
  const registry = createOperationRegistry([{ operations: contentOperations }])
  const context = { app: { access: { mode: "user", sections: "all" }, development: false, user: null }, caller: "mcp" } as const

  await expect(registry.call("content.schema", { collection: "settings" }, context)).resolves.toMatchObject({ failure: { code: "CONTENT_FORBIDDEN", status: 403 }, ok: false })
  canReadDocument = true
  await expect(registry.call("content.schema", { collection: "settings" }, context)).resolves.toMatchObject({ ok: true, output: { name: "settings", kind: "singleton" } })
})

it("lists a document with a blank title under its id", async () => {
  const content = defineContent({
    workspace: await historyWorkspace(cleanup),
    authorize: () => true,
    collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  vi.stubGlobal(Symbol.for("vitehub.content.module"), async () => ({ default: content }))
  await content.collection("posts").save("blank", { data: { title: "   " } })
  await content.collection("posts").save("named", { data: { title: "Named" } })
  const registry = createOperationRegistry([{ operations: contentOperations }])
  const context = { app: { access: { mode: "agent", sections: "all" }, actor: { id: "editor" }, user: null }, caller: "agent" } as const

  const posts = await registry.call("content.list", { collection: "posts" }, context)
  expect(posts).toMatchObject({ ok: true, output: { items: expect.arrayContaining([expect.objectContaining({ id: "blank", title: "blank" }), expect.objectContaining({ id: "named", title: "Named" })]) } })
})

it("reports the cache tags that content.publish dropped", async () => {
  const invalidate = vi.fn()
  const workspace = await historyWorkspace(cleanup)
  const content = defineContent({
    workspace,
    collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) },
    invalidate,
    logger: false,
  })
  cleanup.push(() => content.dispose())
  vi.stubGlobal(Symbol.for("vitehub.content.module"), async () => ({ default: content }))
  const { digest } = await content.collection("posts").save("hello", { data: { title: "Hello" }, body: "Hello" })
  const registry = createOperationRegistry([{ operations: contentOperations }])
  const result = await registry.call("content.publish", { expect: [{ collection: "posts", id: "hello", digest }] }, { app: { access: { mode: "local", sections: "all" }, development: true, user: null, surface: "cli" }, caller: "http" })
  const tags = ["content:posts", "content:posts:hello"]
  expect(invalidate).toHaveBeenCalledWith(tags)
  expect(result).toMatchObject({ ok: true, output: { cache: { dropped: tags, failed: [] } } })
  const publish = contentOperations.find(operation => operation.name === "content.publish")
  expect(publish?.report?.({ cache: { dropped: tags, failed: [] } } as never, {} as never)).toBe("Published the draft documents. Dropped 2 cache tags: content:posts, content:posts:hello.")
})

it("reverts, rebases, and hides a base document for the tenant of the request", async () => {
  const content = defineContent({
    workspace: await historyWorkspace(cleanup),
    tenants: { resolve: ({ request }) => request.headers.get("x-site") },
    collections: { pages: documents({ path: "pages/*.md", fields: { title: z.string(), summary: z.string().optional() }, tenants: "override" }) },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  vi.stubGlobal(Symbol.for("vitehub.content.module"), async () => ({ default: content }))
  const base = content.base.collection("pages")
  await base.save("about", { data: { title: "Base about" } })
  await base.save("contact", { data: { title: "Base contact" } })
  await content.base.publish()
  const registry = createOperationRegistry([{ operations: contentOperations }])
  const request = new Request("https://a.test/", { headers: { "x-site": "a" } })
  const run = (name: string, input: object) => content.tenants.run(request, () => registry.call(`content.${name}`, input, { app: { access: { mode: "local", sections: "all" }, development: true, user: null, surface: "cli" }, caller: "http" }))
  const a = content.tenant("a").collection("pages")

  await a.save("about", { data: { title: "About a" } })
  await a.save("team", { data: { title: "Team of a" } })
  await base.save("about", { data: { title: "Base about", summary: "New summary" } })
  await content.base.publish()
  expect(await run("status", { collection: "pages", id: "about" })).toMatchObject({ ok: true, output: { documents: [{ origin: "override", base: { changed: true } }] } })
  expect(await run("list", { collection: "pages" })).toMatchObject({ ok: true, output: { items: [
    { id: "about", origin: "override", baseChanged: true },
    { id: "contact", origin: "base" },
    { id: "team", origin: "own" },
  ] } })

  expect(await run("rebase", { collection: "pages", id: "about" })).toMatchObject({ ok: true, output: { collection: "pages", id: "about", digest: expect.any(String) } })
  expect(await a.get("about", { ref: "draft" })).toMatchObject({ data: { title: "About a", summary: "New summary" } })

  await a.save("about", { data: { title: "About a, again", summary: "New summary" } })
  await base.save("about", { data: { title: "Base about, new", summary: "New summary" } })
  await content.base.publish()
  expect(await run("rebase", { collection: "pages", id: "about" })).toMatchObject({ ok: true, output: { collection: "pages", conflicts: [{ field: "title" }], id: "about" } })
  expect((await a.get("about", { ref: "draft" }))?.data.title).toBe("About a, again")

  expect(await run("revert", { collection: "pages", id: "about" })).toMatchObject({ ok: true, output: { id: "about" } })
  expect((await a.get("about", { ref: "draft" }))?.data.title).toBe("Base about, new")
  expect(await run("revert", { collection: "pages", id: "team" })).toMatchObject({ ok: false, failure: { code: "CONTENT_OVERRIDE_BASE_MISSING", status: 404 } })

  const contact = await a.raw("contact", { ref: "draft" })
  expect(await run("remove", { collection: "pages", id: "contact", ifDigest: contact!.digest })).toMatchObject({ ok: true, output: { collection: "pages", hidden: true, id: "contact" } })
  expect(await run("rebase", { collection: "pages", id: "contact" })).toMatchObject({ ok: false, failure: { code: "CONTENT_OVERRIDE_HIDDEN", status: 409 } })
  const team = await a.raw("team", { ref: "draft" })
  const removed = await run("remove", { collection: "pages", id: "team", ifDigest: team!.digest })
  expect(removed).toMatchObject({ ok: true, output: { collection: "pages", id: "team" } })
  expect(JSON.stringify(removed)).not.toContain("hidden")
})

async function tenantSetup(authorize: ContentAuthorize = () => true) {
  const content = defineContent({
    workspace: await historyWorkspace(cleanup),
    tenants: { resolve: ({ request }) => request.headers.get("x-site") },
    authorize,
    collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  vi.stubGlobal(Symbol.for("vitehub.content.module"), async () => ({ default: content }))
  const registry = createOperationRegistry([{ operations: contentOperations }])
  const run = (name: string, input: object, request?: Request) => registry.call(`content.${name}`, input, { app: { access: { mode: "user", sections: "all" }, user: null, ...(request ? { request } : {}) }, caller: "http" })
  return { content, run }
}

const titles = async (content: Awaited<ReturnType<typeof tenantSetup>>["content"], tenant: string | null) =>
  (await (tenant === null ? content.base : content.tenant(tenant)).collection("posts").list({ ref: "draft" })).items.map(item => item.id)
const draftText = (title: string) => `---\ntitle: ${title}\n---\nText`

it("writes with the tenant input only in that tenant", async () => {
  const { content, run } = await tenantSetup()
  expect(await run("save", { collection: "posts", id: "hello", text: draftText("In a"), tenant: "a" })).toMatchObject({ ok: true })
  expect(await titles(content, "a")).toEqual(["hello"])
  expect(await titles(content, "b")).toEqual([])
  expect(await titles(content, null)).toEqual([])
  expect(await run("list", { collection: "posts", tenant: "b" })).toMatchObject({ ok: true, output: { items: [] } })
  expect(await run("list", { collection: "posts", tenant: "a" })).toMatchObject({ ok: true, output: { items: [{ id: "hello" }] } })
})

it("takes the tenant of the request when the input has none", async () => {
  const { content, run } = await tenantSetup()
  await content.tenant("b").collection("posts").save("hello", { data: { title: "In b" } })
  const request = new Request("https://b.test/", { headers: { "x-site": "b" } })
  expect(await run("list", { collection: "posts" }, request)).toMatchObject({ ok: true, output: { items: [{ id: "hello" }] } })
  expect(await run("list", { collection: "posts", tenant: "a" }, request)).toMatchObject({ ok: true, output: { items: [] } })
})

it("answers CONTENT_TENANT_REQUIRED without a tenant input and without a request", async () => {
  const { content, run } = await tenantSetup()
  expect(await run("save", { collection: "posts", id: "hello", text: draftText("Lost") })).toMatchObject({ failure: { code: "CONTENT_TENANT_REQUIRED", status: 400 }, ok: false })
  expect(await titles(content, null)).toEqual([])
})

it("answers 400 for a tenant id that is not valid", async () => {
  const { run } = await tenantSetup()
  expect(await run("list", { collection: "posts", tenant: "No Good" })).toMatchObject({ failure: { code: "CONTENT_TENANT_ID_INVALID", status: 400 }, ok: false })
})

it("answers CONTENT_TENANTS_UNDEFINED for a tenant input on an app without tenants", async () => {
  const content = defineContent({ workspace: await historyWorkspace(cleanup), collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) }, logger: false })
  cleanup.push(() => content.dispose())
  vi.stubGlobal(Symbol.for("vitehub.content.module"), async () => ({ default: content }))
  const registry = createOperationRegistry([{ operations: contentOperations }])
  const result = await registry.call("content.save", { collection: "posts", id: "hello", text: draftText("Lost"), tenant: "a" }, { app: { access: { mode: "local", sections: "all" }, development: true, user: null, surface: "cli" }, caller: "http" })
  expect(result).toMatchObject({ failure: { code: "CONTENT_TENANTS_UNDEFINED", status: 400 }, ok: false })
  expect(await content.tenants.list()).toEqual([])
})

it("gives the tenant to the authorize policy", async () => {
  const seen: Array<string | null> = []
  const { run } = await tenantSetup(({ tenant }) => {
    seen.push(tenant)
    return tenant === "a"
  })
  expect(await run("list", { collection: "posts", tenant: "a" })).toMatchObject({ ok: true })
  expect(await run("list", { collection: "posts", tenant: "b" })).toMatchObject({ failure: { code: "CONTENT_FORBIDDEN" }, ok: false })
  expect(seen).toContain("a")
  expect(seen).toContain("b")
})

it("lists the tenants that the caller may read, with content.tenants", async () => {
  const { content, run } = await tenantSetup(({ tenant }) => tenant !== "b")
  for (const tenant of ["a", "b", "c"]) await content.tenant(tenant).collection("posts").save("hello", { data: { title: tenant } })
  expect(await run("tenants", {})).toMatchObject({ ok: true, output: { tenants: ["a", "c"] } })
  expect(await run("tenants", { tenant: "a" })).toMatchObject({ ok: false })
})

async function trashSetup(authorize: ContentAuthorize = () => true) {
  const content = defineContent({
    workspace: await historyWorkspace(cleanup),
    authorize,
    collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  vi.stubGlobal(Symbol.for("vitehub.content.module"), async () => ({ default: content }))
  const registry = createOperationRegistry([{ operations: contentOperations }])
  const run = (name: string, input: object) => registry.call(`content.${name}`, input, { app: { access: { mode: "user", sections: "all" }, user: null }, caller: "mcp" })
  return { content, run }
}

it("restores the last trashed version when content.restore has no revision", async () => {
  const { content, run } = await trashSetup()
  const posts = content.collection("posts")
  await posts.save("hello", { data: { title: "Hello" }, body: "Hi.\n" })
  await posts.remove("hello")
  expect(await run("trash", {})).toMatchObject({ ok: true, output: { entries: [{ collection: "posts", id: "hello" }] } })
  expect(await run("restore", { collection: "posts", id: "hello" })).toMatchObject({ ok: true, output: { id: "hello" } })
  expect(await posts.get("hello", { ref: "draft" })).toMatchObject({ data: { title: "Hello" } })
  expect(await run("trash", {})).toMatchObject({ ok: true, output: { entries: [] } })
  expect(await run("restore", { collection: "posts", id: "hello" })).toMatchObject({ failure: { code: "CONTENT_NOT_IN_TRASH" }, ok: false })
})

it("refuses content.purge for a caller who may not publish", async () => {
  const { content, run } = await trashSetup(({ action }) => action !== "publish")
  const posts = content.collection("posts")
  await posts.save("hello", { data: { title: "Hello" }, body: "" })
  await posts.remove("hello")
  expect(await run("purge", { collection: "posts", id: "hello" })).toMatchObject({ failure: { code: "CONTENT_FORBIDDEN" }, ok: false })
  expect(await run("purge", { olderThan: "0s" })).toMatchObject({ failure: { code: "CONTENT_FORBIDDEN" }, ok: false })
  expect(await posts.trash()).toHaveLength(1)
})

it("purges one trashed document, or every record older than a duration", async () => {
  const { content, run } = await trashSetup()
  const posts = content.collection("posts")
  for (const id of ["a", "b"]) {
    await posts.save(id, { data: { title: id }, body: "" })
    await posts.remove(id)
  }
  expect(await run("purge", { collection: "posts", id: "a" })).toMatchObject({ ok: true, output: { purged: [{ id: "a" }] } })
  expect(await run("purge", { collection: "posts" })).toMatchObject({ failure: { code: "CONTENT_R0014" }, ok: false })
  expect(await run("purge", { olderThan: "0s" })).toMatchObject({ ok: true, output: { purged: [{ id: "b" }] } })
  expect(await posts.trash()).toEqual([])
})

it("lists only the trash of the tenant in the input", async () => {
  const { content, run } = await tenantSetup()
  for (const tenant of ["a", "b"]) {
    const posts = content.tenant(tenant).collection("posts")
    await posts.save(`in-${tenant}`, { data: { title: tenant }, body: "" })
    await posts.remove(`in-${tenant}`)
  }
  expect(await run("trash", { tenant: "a" })).toMatchObject({ ok: true, output: { entries: [{ id: "in-a" }] } })
  expect(await run("trash", { collection: "posts", tenant: "b" })).toMatchObject({ ok: true, output: { entries: [{ id: "in-b" }] } })
  expect(await run("purge", { collection: "posts", id: "in-a", tenant: "b" })).toMatchObject({ failure: { code: "CONTENT_NOT_IN_TRASH" }, ok: false })
  expect(await run("purge", { collection: "posts", id: "in-a", tenant: "a" })).toMatchObject({ ok: true })
})

it("reverts, rebases, and trashes a base document in the tenant of the input", async () => {
  const content = defineContent({
    workspace: await historyWorkspace(cleanup),
    tenants: { resolve: ({ request }) => request.headers.get("x-site") },
    collections: { pages: documents({ path: "pages/*.md", fields: { title: z.string(), summary: z.string().optional() }, tenants: "override" }) },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  vi.stubGlobal(Symbol.for("vitehub.content.module"), async () => ({ default: content }))
  const base = content.base.collection("pages")
  await base.save("about", { data: { title: "Base about" } })
  await content.base.publish()
  const registry = createOperationRegistry([{ operations: contentOperations }])
  const run = (name: string, input: object) => registry.call(`content.${name}`, input, { app: { access: { mode: "local", sections: "all" }, development: true, user: null, surface: "cli" }, caller: "http" })
  const a = content.tenant("a").collection("pages")
  const b = content.tenant("b").collection("pages")
  await a.save("about", { data: { title: "About a" } })
  await b.save("about", { data: { title: "About b" } })

  expect(await run("revert", { collection: "pages", id: "about" })).toMatchObject({ ok: false, failure: { code: "CONTENT_TENANT_REQUIRED", status: 400 } })
  expect(await run("revert", { collection: "pages", id: "about", tenant: "a" })).toMatchObject({ ok: true, output: { id: "about" } })
  expect((await a.get("about", { ref: "draft" }))?.data.title).toBe("Base about")
  expect((await b.get("about", { ref: "draft" }))?.data.title).toBe("About b")

  await base.save("about", { data: { title: "Base about", summary: "New summary" } })
  await content.base.publish()
  expect(await run("rebase", { collection: "pages", id: "about" })).toMatchObject({ ok: false, failure: { code: "CONTENT_TENANT_REQUIRED", status: 400 } })
  expect(await run("rebase", { collection: "pages", id: "about", tenant: "b" })).toMatchObject({ ok: true, output: { id: "about", digest: expect.any(String) } })
  expect(await b.get("about", { ref: "draft" })).toMatchObject({ data: { title: "About b", summary: "New summary" } })
  expect((await a.get("about", { ref: "draft" }))?.data.summary).toBe("New summary")

  const about = await b.raw("about", { ref: "draft" })
  expect(await run("remove", { collection: "pages", id: "about", ifDigest: about!.digest, tenant: "b" })).toMatchObject({ ok: true, output: { hidden: true } })
  expect(await run("trash", { tenant: "b" })).toMatchObject({ ok: true, output: { entries: [] } })
  expect(await run("restore", { collection: "pages", id: "about", tenant: "b" })).toMatchObject({ ok: false, failure: { code: "CONTENT_NOT_IN_TRASH" } })
  expect(await run("revert", { collection: "pages", id: "about", tenant: "b" })).toMatchObject({ ok: true })
  expect((await b.get("about", { ref: "draft" }))?.data.title).toBe("Base about")

  await b.save("team", { data: { title: "Team of b" } })
  const team = await b.raw("team", { ref: "draft" })
  expect(await run("remove", { collection: "pages", id: "team", ifDigest: team!.digest, tenant: "b" })).toMatchObject({ ok: true, output: { id: "team" } })
  expect(await run("trash", { tenant: "b" })).toMatchObject({ ok: true, output: { entries: [{ collection: "pages", id: "team" }] } })
  expect(await run("trash", { tenant: "a" })).toMatchObject({ ok: true, output: { entries: [] } })
  expect(await run("restore", { collection: "pages", id: "team", tenant: "b" })).toMatchObject({ ok: true, output: { id: "team" } })
  expect((await b.get("team", { ref: "draft" }))?.data.title).toBe("Team of b")
})
