import { createOperationRegistry, runOperation } from "@vite-hub/internal/operations"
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
  const result = await runOperation(registry, "content.collections", {}, {
    access: { mode: "agent", sections: "all" }, actor, surface: "agent", user: null,
  })
  expect(result).toMatchObject({ ok: true, value: { collections: [{ name: "posts" }] } })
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
  const run = (name: string, input: object) => runOperation(registry, `content.${name}`, input, {
    access: { mode: "user", sections: "all" }, surface: "mcp", user: null,
  })

  const collection = "posts"
  const oldHistory = await run("revisions", { collection, id: "before" })
  expect(oldHistory).toMatchObject({ ok: true, value: { revisions: [{ message: "First save" }] } })
  expect(JSON.stringify(await run("status", { collection, id: "before" }))).not.toContain("renamedTo")
  expect(await run("publish", { dryRun: true })).toMatchObject({ ok: true, value: { documents: [{ id: "before", change: "delete" }] } })

  allowed = "after"
  const after = await run("revisions", { collection, id: "after", limit: 1 })
  expect(after).toMatchObject({ ok: true, value: { revisions: [{ message: "Second save" }], cursor: expect.any(String) } })
  const page = await content.revisions("posts", "after", { limit: 1 })
  expect(await run("revisions", { collection, id: "after", cursor: page.cursor })).toMatchObject({ ok: true, value: { revisions: [] } })
  expect(JSON.stringify(await run("show", { collection, id: "after" }))).not.toContain("renamedFrom")
  const plan = await run("publish", { dryRun: true })
  expect(plan).toMatchObject({ ok: true, value: { documents: [{ id: "after", change: "add" }] } })
  expect(JSON.stringify(plan)).not.toContain("renamedFrom")
  expect(await run("restore", { collection, id: "after", revision: before.revision })).toMatchObject({ ok: false, code: "CONTENT_NOT_FOUND" })
  const published = await run("publish", { expect: [
    { collection, id: "before", digest: null },
    { collection, id: "after", digest: (await posts.status("after"))?.draft },
  ] })
  expect(published).toMatchObject({ ok: true, value: { revision: { id: expect.any(String) } } })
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
  const run = (input: object) => runOperation(registry, "content.publish", input, {
    access: { mode: "local", sections: "all" }, development: true, surface: "cli", user: null,
  })

  const partial = await run({ collection: "posts", ids: ["after"], dryRun: true })
  expect(partial).toMatchObject({ ok: true, value: { documents: [{ id: "after", locale: "en" }, { id: "after", locale: "es" }] } })
  expect(JSON.stringify(partial)).not.toContain("renamedFrom")
  expect(await run({ collection: "posts", dryRun: true, sourceOnly: true })).toMatchObject({ ok: true, value: { documents: [{ id: "after", locale: "en", renamedFrom: "before" }, { id: "before", locale: "en" }] } })
  const plan = await run({ collection: "posts", dryRun: true })
  expect(plan).toMatchObject({ ok: true, value: { documents: [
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
  const result = await runOperation(registry, "content.publish", { expect: [{ collection: "posts", id: "hello", digest }] }, {
    access: { mode: "local", sections: "all" }, development: true, surface: "cli", user: null,
  })
  expect(result).toMatchObject({ ok: false, code: "WORKSPACE_CONFLICT", status: expected })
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
        components: { note: { props: { icon: { type: "image", store: "media" } } } },
      }),
    },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  Reflect.set(globalThis, Symbol.for("vitehub.content.module"), async () => ({ default: content }))
  cleanup.push(() => { Reflect.deleteProperty(globalThis, Symbol.for("vitehub.content.module")) })
  const registry = createOperationRegistry([{ operations: contentOperations }])
  const context = { access: { mode: "local", sections: "all" }, development: true, surface: "cli", user: null } as const

  await expect(runOperation(registry, "content.schema", { collection: "posts" }, context)).resolves.toMatchObject({
    ok: true,
    value: { name: "posts", url: "/blog/:id", fields: [{ name: "title", type: "string", required: true, description: "The headline" }] },
  })
  await expect(runOperation(registry, "content.schema", { collection: "posts" }, { ...context, access: { mode: "user", sections: "all" }, development: false })).resolves.toMatchObject({ ok: false, status: 403 })
  const mcp = { access: { mode: "user", sections: "all" }, surface: "mcp", user: null } as const
  await expect(runOperation(registry, "content.schema", { collection: "posts" }, mcp)).resolves.toMatchObject({ ok: false, status: 403 })
  await expect(runOperation(registry, "content.schema", { collection: "posts" }, { ...mcp, actor: { id: "reviewer" } })).resolves.toMatchObject({
    ok: true,
    value: { components: { note: { kind: "block", props: { icon: { type: "image", store: "media" } } } } },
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
  const context = { access: { mode: "user", sections: "all" }, development: false, surface: "mcp", user: null } as const

  await expect(runOperation(registry, "content.schema", { collection: "settings" }, context)).resolves.toMatchObject({ ok: false, code: "CONTENT_FORBIDDEN", status: 403 })
  canReadDocument = true
  await expect(runOperation(registry, "content.schema", { collection: "settings" }, context)).resolves.toMatchObject({ ok: true, value: { name: "settings", kind: "singleton" } })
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
  const context = { access: { mode: "agent", sections: "all" }, actor: { id: "editor" }, surface: "agent", user: null } as const

  const posts = await runOperation(registry, "content.list", { collection: "posts" }, context)
  expect(posts).toMatchObject({ ok: true, value: { items: expect.arrayContaining([expect.objectContaining({ id: "blank", title: "blank" }), expect.objectContaining({ id: "named", title: "Named" })]) } })
})
