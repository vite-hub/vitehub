import { createOperationRegistry } from "@vite-hub/internal/operations"
import { ViteHubError } from "@vite-hub/runtime"
import { afterEach, expect, it, vi } from "vitest"
import { z } from "zod"

import { documents, singleton } from "../src/collections.ts"
import { defineContent } from "../src/index.ts"
import { contentOperations } from "../src/operations.ts"
import { historyWorkspace } from "./history-workspace.ts"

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

it("reverts, rebases, and hides a base document for the tenant of the request", { timeout: 30_000 }, async () => {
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
  expect(await run("list", { collection: "pages", ref: "published" })).toMatchObject({ ok: true, output: { items: [
    { id: "about", origin: "base" },
    { id: "contact", origin: "base" },
  ] } })
  await content.base.publish()
  const clashing = (await base.get("about"))!.digest
  expect(await run("rebase", { collection: "pages", id: "about" })).toMatchObject({ ok: true, output: { base: clashing, collection: "pages", conflicts: [{ field: "title" }], id: "about" } })
  expect((await a.get("about", { ref: "draft" }))?.data.title).toBe("About a, again")
  const kept = await a.raw("about", { ref: "draft" })
  expect(await run("save", { collection: "pages", id: "about", ifBaseDigest: clashing, text: kept!.text })).toMatchObject({ ok: true })
  expect((await a.status("about"))?.base).toEqual({ digest: clashing, changed: false })

  await content.tenant("a").publish()
  expect(await run("revert", { collection: "pages", id: "about" })).toMatchObject({ ok: true, output: { id: "about" } })
  expect(await run("show", { collection: "pages", id: "about" })).toMatchObject({ ok: true, output: { status: { state: "changed", origin: "base" } } })
  expect(await run("show", { collection: "pages", id: "about", ref: "published" })).toMatchObject({ ok: true, output: { status: { state: "changed", origin: "override" } } })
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
