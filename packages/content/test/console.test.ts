import { contentTenantRequests } from "../src/tenant-request.ts"
import { ownModule } from "@vite-hub/internal/build/paths"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readViteHubConsoleActionFailure } from "@vite-hub/internal/console"
import { afterEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { documents, optional, reference, singleton } from "../src/collections.ts"
import { defineContent } from "../src/index.ts"
import { createContentConsoleActions } from "../src/runtime/console.ts"
import { contentConsoleSection, findContentPublishRunner } from "../src/vite.ts"
import { historyWorkspace as createHistoryWorkspace } from "./history-workspace.ts"

import type { ContentAuthorize } from "../src/index.ts"

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-content-console-"))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  return root
}

function historyWorkspace(options: { sessions?: boolean } = {}): Promise<string> {
  return createHistoryWorkspace(cleanup, options)
}

const roles: ContentAuthorize = ({ user, action }) => {
  if (user?.role === "editor") return true
  if (user?.role === "writer") return action !== "publish"
  return user?.role === "reader" && action === "read-draft"
}

async function setup(workspace?: string, title: z.ZodType = z.string().min(1), authorize = roles) {
  const content = defineContent({
    workspace: workspace ?? await historyWorkspace(),
    collections: {
      posts: documents({
        path: "posts/**/*.md",
        fields: { title, date: z.coerce.date(), tags: z.array(z.string()).default([]) },
        components: { alert: { description: "A highlighted note.", template: "## Read this", props: { type: { type: "string", default: "info", options: ["info", "warning"], description: "Severity" }, icon: { type: "image", store: "media" } } }, badge: { kind: "inline" } },
      }),
      notes: documents({ path: "notes/*.md", fields: { body: z.string().optional() } }),
    },
    authorize,
    logger: false,
  })
  cleanup.push(() => content.dispose())
  return { actions: createContentConsoleActions({ default: content }), content }
}

type Actions = ReturnType<typeof createContentConsoleActions>
type Context = Parameters<Actions["list"]>[1]

async function publishAll(actions: Actions, context: Context) {
  const { changes } = await actions.list({ collection: "posts" }, context)
  return await actions.publish({ collection: "posts", expect: changes.map(({ id, digest }) => ({ id, digest })) }, context)
}

const editor = { user: { id: "ada", name: "Ada", email: "ada@example.com", role: "editor" } }
const writer = { user: { id: "wes", role: "writer" } }
const reader = { user: { id: "rae", role: "reader" } }
const anonymous = { user: null }
const hello = { collection: "posts", id: "hello", data: { title: "Hello", date: "2026-10-14", tags: ["vue"] }, body: "# Hello\n", ifDigest: null }

async function failure(promise: unknown) {
  try {
    await promise
  }
  catch (error) {
    return readViteHubConsoleActionFailure(error) ?? error
  }
  throw new Error("Expected the action to fail.")
}

describe("Content Console actions", { timeout: 30_000 }, () => {
  it("keeps setup available for a read-only runtime without collections", async () => {
    const content = defineContent({ access: "public", source: { items: async () => [] }, logger: false })
    cleanup.push(() => content.dispose())
    const actions = createContentConsoleActions({ default: content })

    await expect(actions.collections(anonymous)).resolves.toEqual([])
    const setup = await actions.setup!(anonymous)
    expect(setup.schedule).toBeUndefined()
    expect(setup.access).toMatchObject({ message: expect.stringContaining("authorize") })
  })

  it("lists the collections a user may read, with what they may do", async () => {
    const { actions } = await setup()
    const collections = await actions.collections(writer)
    expect(collections.map(collection => collection.name)).toEqual(["posts", "notes"])
    expect(collections[0]).toMatchObject({
      label: "Posts",
      path: "posts/**/*.md",
      titleField: "title",
      access: { read: true, write: true, publish: false },
      schema: { properties: { date: { type: "string", format: "date-time" } } },
    })
    expect(collections[0]!.components).toEqual([
      { name: "alert", kind: "block", label: "Alert", description: "A highlighted note.", template: "## Read this", props: { type: { type: "string", default: "info", options: ["info", "warning"], description: "Severity" }, icon: { type: "image", store: "media" } } },
      { name: "badge", kind: "inline", label: "Badge", props: {} },
    ])
    expect(collections[1]!.components).toBeUndefined()
    expect(await actions.collections(anonymous)).toEqual([])
  })

  it("checks three permissions at a time per list without blocking another user", async () => {
    let active = 0
    let peak = 0
    let writerResumed = false
    const { actions } = await setup(undefined, undefined, async (context) => {
      if (active === 6) throw new Error("Too many policy calls")
      peak = Math.max(peak, ++active)
      if (context.user?.id === writer.user.id) {
        await new Promise<void>(resolve => setImmediate(resolve))
        writerResumed = true
      }
      else await Promise.resolve()
      active--
      if (context.user?.id === reader.user.id && context.collection === "notes") return false
      return roles(context)
    })
    const pending = actions.collections(writer)
    const visible = await actions.collections(reader)
    expect(peak).toBe(6)
    expect(active).toBe(3)
    expect(writerResumed).toBe(false)
    expect(visible.map(entry => [entry.name, entry.access.write])).toEqual([["posts", false]])
    expect((await pending).map(entry => entry.name)).toEqual(["posts", "notes"])
  })

  it("drains slow policy calls after a failure before an immediate retry", async () => {
    let active = 0
    let offline = true
    const { actions } = await setup(undefined, undefined, async (context) => {
      if (context.collection === "posts" && context.action === "read-draft" && offline) throw new Error("Policy offline")
      if (active === 3) throw new Error("Too many policy calls")
      active++
      if (context.collection === "posts") await new Promise<void>(resolve => setImmediate(resolve))
      active--
      return context.collection === "posts"
    })
    await expect(actions.collections(reader)).rejects.toThrow("Policy offline")
    expect(active).toBe(0)
    offline = false
    expect((await actions.collections(reader)).map(collection => collection.name)).toEqual(["posts"])
  })

  it("returns the default sort of a collection", async () => {
    const sorted = defineContent({
      workspace: await historyWorkspace(),
      collections: { posts: documents({ path: "posts/**/*.md", fields: { title: z.string(), date: z.coerce.date() }, sort: { field: "date", direction: "desc" } }) },
      authorize: roles,
      logger: false,
    })
    cleanup.push(() => sorted.dispose())
    const [posts] = await createContentConsoleActions({ default: sorted }).collections(writer)
    expect(posts!.sort).toEqual({ field: "date", direction: "desc" })
  })

  it("checks content.can() with the user before each action", async () => {
    const { actions } = await setup()
    await expect(failure(actions.save(hello, reader))).resolves.toMatchObject({ status: 403, code: "CONTENT_FORBIDDEN" })
    await expect(failure(actions.list({ collection: "posts" }, anonymous))).resolves.toMatchObject({ status: 403 })
    const saved = await actions.save(hello, writer)
    expect(saved).toMatchObject({ id: "hello", state: "draft", data: { title: "Hello", date: "2026-10-14T00:00:00.000Z" } })
    await expect(failure(actions.publish({ collection: "posts", expect: [{ id: "hello", digest: saved.digest }] }, writer))).resolves.toMatchObject({ status: 403, code: "CONTENT_FORBIDDEN" })
    await expect(actions.get({ collection: "posts", id: "hello" }, reader)).resolves.toMatchObject({ body: "# Hello\n" })
    await expect(actions.publish({ collection: "posts", expect: [{ id: "hello", digest: saved.digest }] }, editor)).resolves.toMatchObject({ documents: [{ collection: "posts", id: "hello", change: "add" }] })
  })

  it("saves drafts with invalid fields and refuses to publish them", async () => {
    const { actions } = await setup()
    const draft = await actions.save({ ...hello, data: { title: "", date: "soon" } }, editor)
    expect(draft).toMatchObject({ state: "draft", issues: [expect.objectContaining({ field: "title" }), expect.objectContaining({ field: "date" })] })
    expect(await actions.get({ collection: "posts", id: "hello" }, editor)).toMatchObject({ issues: expect.arrayContaining([expect.objectContaining({ field: "title" })]) })
    const page = await actions.list({ collection: "posts" }, editor)
    expect(page.items[0]).toMatchObject({ id: "hello", issues: 2 })
    expect((await actions.overview({}, editor)).collections[0]!.changes[0]).toMatchObject({ id: "hello", issues: 2 })
    expect(await failure(actions.publish({ collection: "posts", expect: [{ id: "hello", digest: draft.digest }] }, editor))).toMatchObject({
      status: 422,
      code: "CONTENT_INVALID",
      details: { id: "hello", issues: [expect.objectContaining({ field: "title" }), expect.objectContaining({ field: "date" })], documents: [expect.objectContaining({ id: "hello" })] },
    })
    expect(await failure(actions.schedule({ collection: "posts", at: new Date(Date.now() + 3_600_000).toISOString(), expect: [{ id: "hello", digest: draft.digest }] }, editor)))
      .toMatchObject({ status: 422, code: "CONTENT_INVALID" })
    const fixed = await actions.save({ ...hello, ifDigest: draft.digest }, editor)
    expect(fixed.issues).toBeUndefined()
    await expect(actions.publish({ collection: "posts", expect: [{ id: "hello", digest: fixed.digest }] }, editor)).resolves.toMatchObject({ documents: [{ id: "hello" }] })
  })

  it("returns a conflict when the document changed since it was read", async () => {
    const { actions } = await setup()
    const first = await actions.save(hello, editor)
    const second = await actions.save({ ...hello, body: "Second", ifDigest: first.digest }, editor)
    await expect(failure(actions.save({ ...hello, body: "Lost", ifDigest: first.digest }, editor))).resolves.toMatchObject({
      status: 409,
      code: "WORKSPACE_CONFLICT",
      details: { expected: first.digest, actual: second.digest, ref: "draft" },
    })
    await expect(failure(actions.save({ ...hello, ifDigest: null }, editor))).resolves.toMatchObject({ status: 409 })
    await expect(failure(actions.remove({ collection: "posts", id: "hello", ifDigest: first.digest }, editor))).resolves.toMatchObject({ status: 409 })
  })

  it("lists documents with states, counts, search, filters, and facets", async () => {
    const { actions } = await setup()
    await actions.save(hello, editor)
    await actions.save({ ...hello, id: "launch", data: { title: "Launch", date: "2026-10-01", tags: ["release"] } }, editor)
    await publishAll(actions, editor)
    const launch = await actions.get({ collection: "posts", id: "launch" }, editor)
    await actions.save({ ...hello, id: "launch", data: { title: "Launch v2", date: "2026-10-01" }, ifDigest: launch!.digest }, editor)
    await actions.save({ ...hello, id: "idea", data: { title: "Idea", date: "2026-11-01" } }, editor)
    const removed = await actions.get({ collection: "posts", id: "hello" }, editor)
    await actions.remove({ collection: "posts", id: "hello", ifDigest: removed!.digest }, editor)

    const all = await actions.list({ collection: "posts", facets: ["tags"], sort: { field: "date", direction: "desc" } }, reader)
    expect(all.items.map(item => [item.id, item.title, item.state])).toEqual([["idea", "Idea", "draft"], ["launch", "Launch v2", "changed"]])
    expect(all.items.every(item => String(item.digest) === item.digest && String(item.updatedAt) === item.updatedAt)).toBe(true)
    expect(all.states).toEqual({ draft: 1, published: 0, changed: 1, deleted: 1 })
    expect(all.changes).toEqual([
      { id: "hello", state: "deleted", digest: null },
      { id: "idea", state: "draft", digest: all.items[0]!.digest },
      { id: "launch", state: "changed", digest: all.items[1]!.digest },
    ])
    expect(all.total).toBe(2)
    expect(all.facets?.tags).toEqual([])

    const deleted = await actions.list({ collection: "posts", state: "deleted" }, reader)
    expect(deleted.items.map(item => [item.id, item.state, item.digest])).toEqual([["hello", "deleted", null]])
    expect((await actions.list({ collection: "posts", state: "published" }, reader)).items).toEqual([])
    expect((await actions.list({ collection: "posts", search: "v2" }, reader)).items.map(item => item.id)).toEqual(["launch"])
    await expect(failure(actions.list({ collection: "posts", limit: 0 }, reader))).resolves.toMatchObject({ status: 400 })
    await expect(failure(actions.list({ collection: "missing" }, reader))).resolves.toMatchObject({ status: 404, code: "CONTENT_COLLECTION_NOT_FOUND" })
  })

  it("records the author and restores an earlier revision", async () => {
    const { actions } = await setup()
    const first = await actions.save(hello, editor)
    await actions.publish({ collection: "posts", expect: [{ id: "hello", digest: first.digest }] }, editor)
    const second = await actions.save({ ...hello, data: { ...hello.data, title: "Hello again" }, ifDigest: first.digest }, writer)
    const history = await actions.revisions({ collection: "posts", id: "hello" }, reader)
    expect(history.revisions.map(revision => [revision.action, revision.ref, revision.author])).toEqual([
      ["save", "draft", "wes"],
      ["publish", "published", "Ada"],
      ["save", "draft", "Ada"],
    ])
    const oldest = history.revisions.at(-1)!
    const stored = await actions.raw({ collection: "posts", id: "hello", revision: oldest.id }, reader)
    expect(stored).toMatchObject({ path: "posts/hello.md", digest: first.digest, revision: oldest.id })
    expect(stored?.text).toContain("title: Hello\n")
    await expect(actions.raw({ collection: "posts", id: "hello" }, reader)).resolves.toMatchObject({ digest: second.digest })
    await expect(actions.raw({ collection: "posts", id: "missing" }, reader)).resolves.toBeNull()
    await expect(failure(actions.raw({ collection: "posts", id: "hello" }, anonymous))).resolves.toMatchObject({ status: 403 })
    await expect(failure(actions.restore({ collection: "posts", id: "hello", revision: oldest.id, ifDigest: first.digest }, editor))).resolves.toMatchObject({ status: 409 })
    const restored = await actions.restore({ collection: "posts", id: "hello", revision: oldest.id, ifDigest: second.digest }, editor)
    expect(restored).toMatchObject({ data: { title: "Hello" }, state: "published" })
  })

  it("lists a deleted document in the trash, restores it without a revision, and purges only with publish access", async () => {
    const { actions } = await setup()
    const first = await actions.save(hello, editor)
    await actions.remove({ collection: "posts", id: "hello", ifDigest: first.digest }, writer)
    expect(await actions.trash({}, reader)).toEqual({ entries: [{ collection: "posts", id: "hello", published: false, removedAt: expect.any(String), author: "wes" }] })
    await expect(actions.trash({}, anonymous)).resolves.toEqual({ entries: [] })
    await expect(failure(actions.purge({ collection: "posts", id: "hello" }, writer))).resolves.toMatchObject({ status: 403 })

    const restored = await actions.restore({ collection: "posts", id: "hello", ifDigest: null }, writer)
    expect(restored).toMatchObject({ id: "hello", data: { title: "Hello" }, state: "draft" })
    expect(await actions.trash({ collection: "posts" }, reader)).toEqual({ entries: [] })

    await actions.remove({ collection: "posts", id: "hello", ifDigest: restored.digest }, writer)
    await actions.purge({ collection: "posts", id: "hello" }, editor)
    expect(await actions.trash({}, reader)).toEqual({ entries: [] })
  })

  it("renames a document, names the old id in its history, and refuses a taken id", async () => {
    const { actions } = await setup()
    const first = await actions.save(hello, editor)
    await actions.save({ ...hello, id: "taken" }, editor)
    const rename = { collection: "posts", id: "hello", to: "hi", ifDigest: first.digest }
    await expect(failure(actions.rename({ ...rename, to: "taken" }, editor))).resolves.toMatchObject({ status: 409, code: "CONTENT_RENAME_TARGET_EXISTS" })
    await expect(failure(actions.rename(rename, reader))).resolves.toMatchObject({ status: 403 })
    await expect(failure(actions.rename({ ...rename, ifDigest: "stale" }, editor))).resolves.toMatchObject({ status: 409, code: "WORKSPACE_CONFLICT" })
    await expect(actions.rename(rename, editor)).resolves.toMatchObject({ id: "hi", path: "posts/hi.md", data: { title: "Hello" }, state: "draft" })
    await expect(actions.get({ collection: "posts", id: "hello" }, reader)).resolves.toBeNull()
    const history = await actions.revisions({ collection: "posts", id: "hi" }, reader)
    expect(history.revisions.map(revision => [revision.action, revision.renamedFrom])).toEqual([["rename", "hello"], ["save", undefined]])
  })

  it("names the readable documents that link to a draft, with their titles", async () => {
    const content = defineContent({
      workspace: await historyWorkspace(),
      collections: {
        authors: documents({ path: "authors/*.md", fields: { name: z.string().min(1) } }),
        posts: documents({ path: "posts/*.md", fields: { title: z.string().min(1), author: reference("authors"), related: optional(reference("posts", { many: true })) } }),
        news: documents({ path: "news/{locale}/*.md", locales: ["en", "es", "fr"], fields: { title: z.string(), author: reference("authors") } }),
        private: documents({ path: "private/*.md", fields: { title: z.string(), author: reference("authors") } }),
      },
      authorize: ({ action, collection, id }) => action !== "read-draft"
        || (id !== "secret" && id !== "First" && (collection !== "private" || id !== undefined)),
      logger: false,
    })
    cleanup.push(() => content.dispose())
    const actions = createContentConsoleActions({ default: content })
    await actions.save({ collection: "authors", id: "ada", data: { name: "Ada" }, body: "", ifDigest: null }, editor)
    await actions.save({ collection: "authors", id: "alan", data: { name: "Alan" }, body: "", ifDigest: null }, editor)
    for (const [id, title, related] of [["first", "First post", []], ["second", "Second post", ["first"]], ["secret", "Secret post", []]] as const) {
      await actions.save({ collection: "posts", id, data: { title, author: "ada", related }, body: "", ifDigest: null }, editor)
    }
    await content.collection("posts").save("First", { data: { title: "Private title", author: "alan" } })
    await content.collection("private").save("one", { data: { title: "Hidden collection", author: "ada" } })
    await content.collection("news").save("story", { data: { title: "Source title", author: "alan" } })
    await content.collection("news").save("story", { data: { title: "Título", author: "ada" } }, { locale: "es" })
    await content.collection("news").save("only-es", { data: { title: "Solo", author: "ada" } }, { locale: "es" })

    const ada = await actions.get({ collection: "authors", id: "ada" }, editor)
    expect(ada?.usedIn).toEqual(expect.arrayContaining([
      { collection: "posts", id: "first", title: "First post" },
      { collection: "posts", id: "second", title: "Second post" },
      { collection: "news", id: "story", locale: "es", title: "Título" },
      { collection: "news", id: "only-es", locale: "es", title: "Solo" },
    ]))
    expect(ada?.usedIn).toHaveLength(4)
    expect((await actions.get({ collection: "posts", id: "first" }, editor))?.usedIn).toEqual([{ collection: "posts", id: "second", title: "Second post" }])
    expect((await actions.get({ collection: "authors", id: "alan" }, editor))?.usedIn).toEqual([{ collection: "news", id: "story", locale: "en", title: "Source title" }])
    expect(await actions.get({ collection: "private", id: "one" }, editor)).not.toBeNull()
    expect(await actions.save({ collection: "authors", id: "ada", data: { name: "Ada L." }, body: "", ifDigest: ada!.digest }, editor)).not.toHaveProperty("usedIn")
  })

  it("opens and restores pre-rename history at the new id without bypassing read permissions", async () => {
    const { actions } = await setup(undefined, undefined, (input) => roles(input)
      && !(input.user?.id === "restricted" && input.action === "read-draft" && input.id === "hello"))
    const first = await actions.save(hello, editor)
    const changed = await actions.save({ ...hello, body: "Changed", ifDigest: first.digest }, editor)
    const renamed = await actions.rename({ collection: "posts", id: "hello", to: "hi", ifDigest: changed.digest }, editor)
    const history = await actions.revisions({ collection: "posts", id: "hi" }, reader)
    expect(history.revisions).toContainEqual(expect.objectContaining({ id: first.revision }))

    const earlier = { collection: "posts", id: "hi", revision: first.revision }
    const restricted = { user: { ...editor.user, id: "restricted" } }
    await expect(actions.raw(earlier, restricted)).resolves.toBeNull()
    await expect(failure(actions.restore({ ...earlier, ifDigest: renamed.digest }, restricted))).resolves.toMatchObject({ status: 404 })
    await expect(actions.raw(earlier, reader)).resolves.toMatchObject({ id: "hello", path: "posts/hello.md", digest: first.digest })
    await expect(actions.restore({ ...earlier, ifDigest: renamed.digest }, editor)).resolves.toMatchObject({ id: "hi", body: hello.body })
    await expect(actions.get({ collection: "posts", id: "hello" }, reader)).resolves.toBeNull()
  })

  it("publishes a rename only when both sides were reviewed and authorized", async () => {
    const { actions } = await setup(undefined, undefined, (input) => roles(input)
      && !(input.user?.id === "restricted" && input.action === "publish" && input.id === "hello"))
    const first = await actions.save(hello, editor)
    await publishAll(actions, editor)
    const renamed = await actions.rename({ collection: "posts", id: "hello", to: "hi", ifDigest: first.digest }, editor)
    const addition = { id: "hi", digest: renamed.digest }
    const deletion = { id: "hello", digest: null }
    const publish = { collection: "posts", expect: [addition, deletion] }

    await expect(failure(actions.publish({ ...publish, expect: [addition] }, editor))).resolves.toMatchObject({ status: 409, code: "CONTENT_RENAME_PUBLISH_PAIR_REQUIRED" })
    await expect(failure(actions.publish({ ...publish, expect: [deletion] }, editor))).resolves.toMatchObject({ status: 409, code: "CONTENT_RENAME_PUBLISH_PAIR_REQUIRED" })
    await expect(failure(actions.publish(publish, { user: { ...editor.user, id: "restricted" } }))).resolves.toMatchObject({ status: 403 })
    await expect(failure(actions.publish({ ...publish, expect: [{ ...addition, digest: "stale" }, deletion] }, editor))).resolves.toMatchObject({ status: 409, code: "WORKSPACE_CONFLICT" })
    await expect(actions.get({ collection: "posts", id: "hello", ref: "published" }, reader)).resolves.not.toBeNull()
    await expect(actions.get({ collection: "posts", id: "hi", ref: "published" }, reader)).resolves.toBeNull()

    await expect(actions.publish(publish, editor)).resolves.toMatchObject({ documents: [{ id: "hi", change: "add", renamedFrom: "hello" }, { id: "hello", change: "delete" }] })
    await expect(actions.get({ collection: "posts", id: "hello", ref: "published" }, reader)).resolves.toBeNull()
    await expect(actions.get({ collection: "posts", id: "hi", ref: "published" }, reader)).resolves.not.toBeNull()
  })

  it("publishes only the reviewed drafts and names the documents that moved", async () => {
    const { actions } = await setup()
    const first = await actions.save(hello, editor)
    const reviewed = await actions.list({ collection: "posts" }, editor)
    const newer = await actions.save({ ...hello, body: "Edited after review", ifDigest: first.digest }, writer)
    const conflict = await failure(actions.publish({ collection: "posts", expect: reviewed.changes }, editor))
    expect(conflict).toMatchObject({
      status: 409,
      code: "WORKSPACE_CONFLICT",
      details: { ref: "draft", documents: [{ id: "hello", expected: first.digest, actual: newer.digest }] },
    })
    expect((await actions.list({ collection: "posts" }, editor)).states).toMatchObject({ draft: 1, published: 0 })
    await expect(publishAll(actions, editor)).resolves.toMatchObject({ documents: [{ id: "hello", change: "add" }] })
    await expect(failure(actions.publish({ collection: "posts", expect: [] }, editor))).resolves.toMatchObject({ status: 400 })
    await expect(failure(actions.publish({ collection: "posts" } as never, editor))).resolves.toMatchObject({ status: 400 })
  })

  it("names the draft that no longer validates when publishing", async () => {
    const workspace = await historyWorkspace()
    const before = await setup(workspace)
    await before.actions.save(hello, editor)
    const after = await setup(workspace, z.string().min(10))
    const { changes } = await after.actions.list({ collection: "posts" }, editor)
    await expect(failure(after.actions.publish({ collection: "posts", expect: changes }, editor))).resolves.toMatchObject({
      status: 422,
      code: "CONTENT_INVALID",
      details: { id: "hello", issues: [expect.objectContaining({ field: "title" })] },
    })
  })

  it("lists the three documents changed last in each collection, newest first", async () => {
    const workspace = await historyWorkspace()
    const { actions } = await setup(workspace)
    for (const id of ["one", "two", "three", "four"]) {
      await actions.save({ ...hello, id, data: { title: id.toUpperCase(), date: "2026-10-01" } }, editor)
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    const one = await actions.get({ collection: "posts", id: "one" }, editor)
    await actions.save({ ...hello, id: "one", data: { title: "ONE v2", date: "2026-10-01" }, ifDigest: one!.digest }, editor)

    const posts = (await actions.overview({}, editor)).collections.find(entry => entry.name === "posts")!
    expect(posts.recent.map(entry => [entry.id, entry.title])).toEqual([["one", "ONE v2"], ["four", "FOUR"], ["three", "THREE"]])
    expect(posts.recent[0]!.updatedAt >= posts.recent[1]!.updatedAt).toBe(true)
    expect((await actions.overview({ activity: 0 }, editor)).collections.find(entry => entry.name === "posts")!.recent).toEqual([])
  })

  it("summarizes the collections a user may read for the dashboard", async () => {
    const workspace = await historyWorkspace()
    const { actions } = await setup(workspace)
    await actions.save(hello, editor)
    await actions.save({ ...hello, id: "launch", data: { title: "Launch", date: "2026-10-01" } }, writer)
    await publishAll(actions, editor)
    const launch = await actions.get({ collection: "posts", id: "launch" }, editor)
    await actions.save({ ...hello, id: "launch", data: { title: "Launch v2", date: "2026-10-01" }, ifDigest: launch!.digest }, writer)
    await actions.save({ collection: "notes", id: "todo", data: {}, body: "Remember the milk", ifDigest: null }, writer)
    const removed = await actions.get({ collection: "posts", id: "hello" }, editor)
    await actions.remove({ collection: "posts", id: "hello", ifDigest: removed!.digest }, editor)

    const overview = await actions.overview({}, reader)
    expect(overview.collections).toEqual([
      {
        name: "posts",
        states: { draft: 0, published: 0, changed: 1, deleted: 1 },
        changes: [
          { id: "launch", state: "changed", digest: expect.any(String), title: "Launch v2", updatedAt: expect.any(String) },
          { id: "hello", state: "deleted", digest: null, title: "Hello", updatedAt: null },
        ],
        scheduled: [],
        recent: [{ id: "launch", title: "Launch v2", updatedAt: expect.any(String) }],
      },
      {
        name: "notes",
        states: { draft: 1, published: 0, changed: 0, deleted: 0 },
        changes: [{ id: "todo", state: "draft", digest: expect.any(String), title: "todo", updatedAt: expect.any(String) }],
        scheduled: [],
        recent: [{ id: "todo", title: "todo", updatedAt: expect.any(String) }],
      },
    ])
    expect(overview.activity[0]).toMatchObject({ action: "remove", ref: "draft", author: "Ada", documents: [{ collection: "posts", id: "hello", title: "Hello" }] })
    expect(overview.activity.find(entry => entry.action === "publish")).toMatchObject({
      ref: "published",
      documents: expect.arrayContaining([{ collection: "posts", id: "hello", title: "Hello" }, { collection: "posts", id: "launch", title: "Launch v2" }]),
    })
    expect(overview.activity).toHaveLength(6)
    expect((await actions.overview({ activity: 2 }, reader)).activity).toHaveLength(2)
    expect((await actions.overview({ activity: 0 }, reader)).activity).toEqual([])
    await expect(actions.overview({}, anonymous)).resolves.toEqual({ collections: [], activity: [] })
    await expect(failure(actions.overview({ activity: 51 }, reader))).resolves.toMatchObject({ status: 400 })

    const postsOnly = defineContent({
      workspace,
      collections: {
        posts: documents({ path: "posts/**/*.md", fields: { title: z.string().min(1), date: z.coerce.date(), tags: z.array(z.string()).default([]) } }),
        notes: documents({ path: "notes/*.md", fields: { body: z.string().optional() } }),
      },
      authorize: ({ collection, action }) => collection === "posts" && action === "read-draft",
      logger: false,
    })
    cleanup.push(() => postsOnly.dispose())
    const scoped = await createContentConsoleActions({ default: postsOnly }).overview({}, reader)
    expect(scoped.collections.map(collection => collection.name)).toEqual(["posts"])
    expect(scoped.activity.flatMap(entry => entry.documents.map(document => document.collection))).not.toContain("notes")
  })

  it("names collections and documents with the definition label and title field", async () => {
    const content = defineContent({
      workspace: await historyWorkspace(),
      collections: {
        people: documents({ path: "people/*.json", label: { singular: "Person", plural: "People" }, titleField: "name", fields: { handle: z.string(), name: z.string().optional() } }),
        landing: singleton({ path: "landing.json", fields: { slug: z.string() }, url: ({ data }) => `/${data.slug}` }),
        settings: singleton({ path: "settings.json", label: "Site settings", fields: { title: z.string() } }),
        posts: documents({ path: "posts/*.md", fields: { title: z.string() } }),
      },
      authorize: roles,
      logger: false,
    })
    cleanup.push(() => content.dispose())
    expect(content.collection("people")).toMatchObject({ label: "People", singularLabel: "Person", titleField: "name" })
    expect(content.collection("posts")).toMatchObject({ label: "Posts", titleField: "title" })
    expect(content.collection("posts").singularLabel).toBeUndefined()
    const actions = createContentConsoleActions({ default: content })
    expect(await actions.collections(editor)).toEqual([
      expect.objectContaining({ name: "people", label: "People", singularLabel: "Person", titleField: "name" }),
      expect.objectContaining({ name: "landing", kind: "singleton", routable: true }),
      expect.objectContaining({ name: "settings", label: "Site settings", kind: "singleton", titleField: "title" }),
      expect.objectContaining({ name: "posts", label: "Posts", titleField: "title" }),
    ])
    await actions.save({ collection: "people", id: "ada", data: { handle: "ada", name: "Ada Lovelace" }, body: "", ifDigest: null }, editor)
    await actions.save({ collection: "settings", id: "settings", data: { title: "ViteHub" }, body: "", ifDigest: null }, editor)
    expect((await actions.list({ collection: "people" }, editor)).items[0]).toMatchObject({ id: "ada", title: "Ada Lovelace" })
    const overview = await actions.overview({}, editor)
    expect(overview.collections.find(entry => entry.name === "settings")?.changes).toEqual([expect.objectContaining({ id: "settings", title: "Site settings" })])
    expect(overview.activity[0]?.documents).toEqual([{ collection: "settings", id: "settings", title: "Site settings" }])
  })

  it("rejects labels and title fields that the definition cannot use", () => {
    expect(() => documents({ path: "people/*.json", label: "", fields: {} })).toThrow(/label must be a non-empty string or \{ singular, plural \}/)
    // @ts-expect-error A collection label needs both names.
    expect(() => documents({ path: "people/*.json", label: { singular: "Person" }, fields: {} })).toThrow(/label must be/)
    // @ts-expect-error A singleton has one document, so its label is one string.
    expect(() => singleton({ path: "settings.json", label: { singular: "Setting", plural: "Settings" }, fields: {} })).toThrow(/singleton\("settings.json"\) label must be a non-empty string\./)
    // @ts-expect-error titleField names one of the fields.
    expect(() => documents({ path: "people/*.json", titleField: "name", fields: { handle: z.string() } })).toThrow(/titleField must name one of its fields/)
  })

  it("names the missing access policy instead of an empty section", async () => {
    const { actions } = await setup()
    expect(await actions.setup?.(editor)).toEqual({ live: { unavailable: expect.stringContaining("room authority") } })
    const open = defineContent({ workspace: await historyWorkspace(), collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) }, logger: false })
    cleanup.push(() => open.dispose())
    expect(open.hasPolicy).toBe(false)
    const withoutPolicy = createContentConsoleActions({ default: open })
    await expect(withoutPolicy.collections(editor)).resolves.toEqual([])
    expect(await withoutPolicy.setup?.(editor)).toEqual({
      access: { message: expect.stringContaining("Add `authorize` to `defineContent()`"), docs: "https://vitehub.dev/docs/content/configure#access" },
      live: { unavailable: expect.any(String) },
    })
  })

  it("searches drafts across readable collections by title, id, fields, and body", async () => {
    const { actions } = await setup()
    await actions.save(hello, editor)
    await actions.save({ ...hello, id: "2026/spring", data: { title: "Spring update", date: "2026-03-01" }, body: "Ship it\n" }, editor)
    await actions.save({ collection: "notes", id: "todo", data: { body: "Say hello to the team" }, body: "", ifDigest: null }, editor)
    await actions.save({ ...hello, id: "release", data: { title: "Release", date: "2026-04-01" }, body: "Hello from the release\n" }, editor)
    await publishAll(actions, editor)
    await actions.save({ ...hello, id: "draft-hello", data: { title: "Say Hello", date: "2026-10-02" } }, editor)

    const results = await actions.search({ query: "hello" }, reader)
    expect(results.items.map(item => [item.collection, item.id, item.title, item.state])).toEqual([
      ["posts", "hello", "Hello", "published"],
      ["posts", "draft-hello", "Say Hello", "draft"],
      ["posts", "release", "Release", "published"],
      ["notes", "todo", "todo", "draft"],
    ])
    expect((await actions.search({ query: "2026/" }, reader)).items.map(item => item.id)).toEqual(["2026/spring"])
    expect((await actions.search({ query: "ship" }, reader)).items.map(item => item.id)).toEqual(["2026/spring"])
    expect((await actions.search({ query: "hello", limit: 1 }, reader)).items).toHaveLength(1)
    await expect(actions.search({ query: "hello" }, anonymous)).resolves.toEqual({ items: [] })
    await expect(failure(actions.search({ query: " " }, reader))).resolves.toMatchObject({ status: 400 })
    await expect(failure(actions.search({ query: "a", limit: 51 }, reader))).resolves.toMatchObject({ status: 400 })
  })

  it("hides documents a per-document policy denies from the list, dashboard, and search", async () => {
    const workspace = await historyWorkspace()
    const { actions: editorActions } = await setup(workspace)
    await editorActions.save(hello, editor)
    await editorActions.save({ ...hello, id: "secret", data: { title: "Hello secret", date: "2026-10-03" } }, editor)
    await editorActions.save({ ...hello, id: "gone", data: { title: "Hello gone", date: "2026-10-04" } }, editor)
    await publishAll(editorActions, editor)
    const gone = await editorActions.get({ collection: "posts", id: "gone" }, editor)
    await editorActions.remove({ collection: "posts", id: "gone", ifDigest: gone!.digest }, editor)

    const hidden = new Set(["secret", "gone"])
    const scoped = defineContent({
      workspace,
      collections: {
        posts: documents({ path: "posts/**/*.md", fields: { title: z.string().min(1), date: z.coerce.date(), tags: z.array(z.string()).default([]) } }),
      },
      authorize: ({ action, id }) => action === "read-draft" && !(id !== undefined && hidden.has(id)),
      logger: false,
    })
    cleanup.push(() => scoped.dispose())
    const actions = createContentConsoleActions({ default: scoped })

    const listed = await actions.list({ collection: "posts" }, reader)
    expect(listed.items.map(item => item.id)).toEqual(["hello"])
    expect(listed.states).toEqual({ draft: 0, published: 1, changed: 0, deleted: 0 })

    const overview = await actions.overview({}, reader)
    expect(overview.collections).toEqual([{ name: "posts", states: { draft: 0, published: 1, changed: 0, deleted: 0 }, changes: [], scheduled: [], recent: [{ id: "hello", title: "Hello", updatedAt: expect.any(String) }] }])
    const named = overview.activity.flatMap(entry => entry.documents)
    expect(named.length).toBeGreaterThan(0)
    expect(named.map(document => document.id)).toEqual(named.map(() => "hello"))
    expect(JSON.stringify(overview)).not.toMatch(/secret|gone/i)

    expect((await actions.search({ query: "hello" }, reader)).items.map(item => item.id)).toEqual(["hello"])
    expect((await actions.search({ query: "secret" }, reader)).items).toEqual([])
  })

  it("resolves a page path to its readable document and state", async () => {
    const workspace = await historyWorkspace()
    const hidden = new Set(["secret"])
    const content = defineContent({
      workspace,
      collections: {
        posts: documents({ path: "posts/*.md", fields: { title: z.string() }, url: "/blog/:id" }),
      },
      authorize: ({ id }) => !(id !== undefined && hidden.has(id)),
      logger: false,
    })
    cleanup.push(() => content.dispose())
    const actions = createContentConsoleActions({ default: content })
    const posts = content.collection("posts")
    const save = async (id: string, title: string) => await posts.save(id, { data: { title } })
    await save("hello", "Hello")
    await save("secret", "Secret")
    await content.publish()
    await save("later", "Later")

    expect(await actions.get({ collection: "posts", id: "later" }, editor)).toMatchObject({
      draftSharePath: "/_vitehub/site?kind=preview&section=content&collection=posts&id=later",
    })
    expect(await actions.resolve({ path: "/blog/hello" }, editor)).toEqual({ collection: "posts", id: "hello", state: "published" })
    await save("hello", "Hello again")
    expect(await actions.resolve({ path: "/blog/hello" }, editor)).toEqual({ collection: "posts", id: "hello", state: "changed" })
    expect(await actions.resolve({ path: "/blog/later" }, editor)).toEqual({ collection: "posts", id: "later", state: "draft" })
    expect(await actions.resolve({ path: "/blog/missing" }, editor)).toBeNull()
    expect(await actions.resolve({ path: "/blog/secret" }, editor)).toBeNull()
    await expect(failure(actions.resolve({} as never, editor))).resolves.toMatchObject({ status: 400 })
  })

  it("rejects malformed input without calling the runtime", async () => {
    const { actions } = await setup()
    await expect(failure(actions.save({ ...hello, ifDigest: undefined } as never, editor))).resolves.toMatchObject({ status: 400 })
    await expect(failure(actions.save({ ...hello, body: 1 } as never, editor))).resolves.toMatchObject({ status: 400 })
    await expect(failure(actions.save({ ...hello, id: "../escape" }, editor))).resolves.toMatchObject({ status: 400, code: "CONTENT_DOCUMENT_ID_INVALID" })
    await expect(failure(actions.get(null as never, editor))).resolves.toMatchObject({ status: 400 })
  })

  it("finds the draft and published documents that use Blob pathnames", async () => {
    const content = defineContent({
      workspace: await historyWorkspace(),
      collections: {
        posts: documents({
          path: "posts/*.md",
          fields: { title: z.string(), cover: z.object({ pathname: z.string(), contentType: z.string().optional() }).optional(), gallery: z.array(z.string()).default([]) },
        }),
        notes: documents({ path: "notes/*.md", fields: { title: z.string() } }),
      },
      authorize: ({ user, collection }) => user?.role === "editor" || (user?.role === "writer" && collection === "posts"),
      logger: false,
    })
    cleanup.push(() => content.dispose())
    const actions = createContentConsoleActions({ default: content })
    const cover = { pathname: "heroes/launch.jpg", contentType: "image/jpeg" }
    const launch = await actions.save({ collection: "posts", id: "launch", data: { title: "Launch", cover }, body: "Text\n", ifDigest: null }, editor)
    await actions.publish({ collection: "posts", expect: [{ id: "launch", digest: launch.digest }] }, editor)
    await actions.save({ collection: "posts", id: "launch", data: { title: "Launch" }, body: "Text\n", ifDigest: launch.digest }, editor)
    await actions.save({ collection: "posts", id: "gallery", data: { title: "Gallery", gallery: ["heroes/launch.jpg"] }, body: "", ifDigest: null }, editor)
    await actions.save({ collection: "notes", id: "body", data: { title: "In the body" }, body: "![Launch](heroes/launch.jpg \"Launch image\")\n", ifDigest: null }, editor)
    await actions.save({ collection: "notes", id: "balanced", data: { title: "Balanced" }, body: "![Launch](heroes/launch.jpg (mobile (wide)))\n", ifDigest: null }, editor)
    await actions.save({ collection: "notes", id: "near", data: { title: "Near match" }, body: "![Launch](heroes/launch.jpg.bak)\n", ifDigest: null }, editor)
    await actions.save({ collection: "notes", id: "prose", data: { title: "Prose" }, body: "See this text ](heroes/launch.jpg)\n", ifDigest: null }, editor)
    await actions.save({ collection: "notes", id: "escaped", data: { title: "Escaped" }, body: "![Launch](<heroes/launch\\.jpg>)\n", ifDigest: null }, editor)
    const found = await actions.references({ pathnames: ["heroes/launch.jpg", "unused.png"] }, editor)
    expect(found.references["unused.png"]).toEqual([])
    expect(found.references["heroes/launch.jpg"]).toEqual(expect.arrayContaining([
      { collection: "posts", id: "launch", title: "Launch", refs: ["published"] },
      { collection: "posts", id: "gallery", title: "Gallery", refs: ["draft"] },
      { collection: "notes", id: "body", title: "In the body", refs: ["draft"] },
      { collection: "notes", id: "balanced", title: "Balanced", refs: ["draft"] },
      { collection: "notes", id: "escaped", title: "Escaped", refs: ["draft"] },
    ]))
    expect(found.references["heroes/launch.jpg"]).toHaveLength(5)
    const scoped = await actions.references({ pathnames: ["heroes/launch.jpg"] }, writer)
    expect(scoped.references["heroes/launch.jpg"]!.map(reference => reference.collection)).toEqual(["posts", "posts"])
    await expect(failure(actions.references({ pathnames: Array.from({ length: 101 }, (_, index) => `${index}.png`) }, editor))).resolves.toMatchObject({ status: 400 })
  })

  it("hides documents a per-document policy denies from the media references", async () => {
    const workspace = await historyWorkspace()
    const cover = { pathname: "heroes/launch.jpg" }
    const fields = { title: z.string(), cover: z.object({ pathname: z.string() }).optional() }
    const hidden = new Set(["secret", "aside", "gone"])
    const content = defineContent({
      workspace,
      collections: { posts: documents({ path: "posts/*.md", fields }) },
      authorize: ({ user, action, id }) => user?.role === "editor" || (user?.role === "reader" && action === "read-draft" && !(id !== undefined && hidden.has(id))),
      logger: false,
    })
    cleanup.push(() => content.dispose())
    const actions = createContentConsoleActions({ default: content })
    await actions.save({ collection: "posts", id: "launch", data: { title: "Launch", cover }, body: "", ifDigest: null }, editor)
    await actions.save({ collection: "posts", id: "secret", data: { title: "Secret plan", cover }, body: "", ifDigest: null }, editor)
    await actions.save({ collection: "posts", id: "aside", data: { title: "Hidden aside" }, body: "![Launch](heroes/launch.jpg)\n", ifDigest: null }, editor)
    await actions.save({ collection: "posts", id: "gone", data: { title: "Deleted document", cover }, body: "", ifDigest: null }, editor)
    await publishAll(actions, editor)
    const gone = await actions.get({ collection: "posts", id: "gone" }, editor)
    await actions.remove({ collection: "posts", id: "gone", ifDigest: gone!.digest }, editor)

    const all = await actions.references({ pathnames: ["heroes/launch.jpg"] }, editor)
    expect(all.references["heroes/launch.jpg"]!.map(reference => reference.id).sort()).toEqual(["aside", "gone", "launch", "secret"])
    const found = await actions.references({ pathnames: ["heroes/launch.jpg"] }, reader)
    expect(found.references["heroes/launch.jpg"]).toEqual([{ collection: "posts", id: "launch", title: "Launch", refs: ["draft", "published"] }])
    expect(JSON.stringify(found)).not.toMatch(/secret|aside|gone/i)
  })

  it("gives media access from the widest collection access", async () => {
    const { actions } = await setup()
    await expect(actions.mediaAccess(editor)).resolves.toEqual({ read: true, write: true, manage: true })
    await expect(actions.mediaAccess(writer)).resolves.toEqual({ read: true, write: true, manage: false })
    await expect(actions.mediaAccess(reader)).resolves.toEqual({ read: true, write: false, manage: false })
    await expect(actions.mediaAccess(anonymous)).resolves.toEqual({ read: false, write: false, manage: false })
  })

  it("requires the defineContent() runtime as the default export", () => {
    expect(() => createContentConsoleActions({})).toThrow("must default-export the defineContent() runtime")
    expect(() => createContentConsoleActions({ default: { collection: () => undefined } })).toThrow(expect.objectContaining({ code: "CONTENT_RUNTIME_EXPORT_INVALID" }))
  })
})

describe("Content Console sessions", { timeout: 30_000 }, () => {
  const tabA = "console-tab-0001"
  const tabB = "console-tab-0002"

  it("reports presence with the Console user and marks this tab", async () => {
    const { actions } = await setup(await historyWorkspace({ sessions: true }))
    const viewing = await actions.session({ collection: "posts", id: "hello", session: tabA, action: "report", kind: "view" }, editor)
    expect(viewing).toMatchObject({
      user: { id: "ada", name: "Ada" },
      available: true,
      editing: false,
      lease: true,
      holder: null,
      sessions: [{ collection: "posts", id: "hello", user: { id: "ada", name: "Ada" }, kind: "view", since: null, self: true }],
    })
    const other = await actions.session({ collection: "posts", id: "hello", session: tabB, action: "report", kind: "view" }, writer)
    expect(other.sessions.map(entry => [entry.user.name, entry.self])).toEqual(expect.arrayContaining([["Ada", false], ["wes", true]]))
    expect(JSON.stringify(other)).not.toContain(tabA)
  })

  it("takes the lease on first edit, blocks other tabs, and hands it over", async () => {
    const { actions } = await setup(await historyWorkspace({ sessions: true }))
    const created = await actions.save({ ...hello, session: tabA }, editor)
    const acquired = await actions.session({ collection: "posts", id: "hello", session: tabA, action: "acquire" }, editor)
    expect(acquired).toMatchObject({ editing: true, digest: created.digest })
    const blocked = await actions.session({ collection: "posts", id: "hello", session: tabB, action: "acquire" }, writer)
    expect(blocked).toMatchObject({ editing: false, holder: { user: { name: "Ada" }, kind: "edit", self: false } })
    expect(blocked.holder!.since).toEqual(expect.any(String))
    expect(await failure(actions.save({ ...hello, ifDigest: created.digest, session: tabB }, writer))).toMatchObject({
      status: 409,
      code: "CONTENT_LEASE_HELD",
      message: "Ada is editing this document.",
      details: { holder: { user: { id: "ada", name: "Ada" }, since: blocked.holder!.since } },
    })
    const saved = await actions.save({ ...hello, data: { ...hello.data, title: "By Ada" }, ifDigest: created.digest, session: tabA }, editor)
    const taken = await actions.session({ collection: "posts", id: "hello", session: tabB, action: "takeover" }, writer)
    expect(taken).toMatchObject({ editing: true, holder: { user: { id: "wes" }, self: true } })
    const former = await actions.session({ collection: "posts", id: "hello", session: tabA, action: "report", kind: "edit", input: true }, editor)
    expect(former).toMatchObject({ editing: false, holder: { user: { id: "wes" } } })
    expect(await failure(actions.save({ ...hello, ifDigest: saved.digest, session: tabA }, editor))).toMatchObject({ status: 409, code: "CONTENT_LEASE_HELD" })
    await actions.session({ collection: "posts", id: "hello", session: tabB, action: "release" }, writer)
    await expect(actions.save({ ...hello, ifDigest: saved.digest, session: tabA }, editor)).resolves.toMatchObject({ id: "hello" })
  })

  it("needs write access to take the lease and read access to report", async () => {
    const { actions } = await setup(await historyWorkspace({ sessions: true }))
    await expect(actions.session({ collection: "posts", id: "hello", session: tabA, action: "report", kind: "view" }, reader)).resolves.toMatchObject({ editing: false })
    expect(await failure(actions.session({ collection: "posts", id: "hello", session: tabA, action: "acquire" }, reader))).toMatchObject({ status: 403 })
    expect(await failure(actions.session({ collection: "posts", id: "hello", session: tabA, action: "takeover" }, reader))).toMatchObject({ status: 403 })
    expect(await failure(actions.session({ collection: "posts", id: "hello", session: tabA, action: "report" }, anonymous))).toMatchObject({ status: 403 })
    expect(await failure(actions.session({ collection: "posts", id: "hello", session: tabA, action: "steal" as never }, editor))).toMatchObject({ status: 400 })
  })

  it("lists open tabs across readable collections for list rows and the dashboard", async () => {
    const { actions } = await setup(await historyWorkspace({ sessions: true }))
    await actions.session({ collection: "posts", id: "hello", session: tabA, action: "acquire" }, editor)
    await actions.session({ collection: "notes", id: "today", session: tabB, action: "report", kind: "view" }, writer)
    const all = await actions.sessions({ session: tabA }, editor)
    expect(all).toMatchObject({ user: { id: "ada" }, available: true })
    expect(all.sessions.map(entry => `${entry.collection}/${entry.id}:${entry.user.name}:${entry.kind}:${entry.self}`)).toEqual(["notes/today:wes:view:false", "posts/hello:Ada:edit:true"])
    expect((await actions.sessions({ collection: "posts" }, reader)).sessions.map(entry => entry.id)).toEqual(["hello"])
    expect(await failure(actions.sessions({ collection: "posts" }, anonymous))).toMatchObject({ status: 403 })
  })

  it("hides the sessions of documents a per-document policy denies", async () => {
    const workspace = await historyWorkspace({ sessions: true })
    const { actions: editorActions } = await setup(workspace)
    await editorActions.session({ collection: "posts", id: "hello", session: tabA, action: "acquire" }, editor)
    await editorActions.session({ collection: "posts", id: "secret", session: tabB, action: "report", kind: "view" }, editor)
    expect((await editorActions.sessions({}, editor)).sessions.map(entry => entry.id).sort()).toEqual(["hello", "secret"])

    const scoped = defineContent({
      workspace,
      collections: { posts: documents({ path: "posts/**/*.md", fields: { title: z.string().min(1) } }) },
      authorize: ({ action, id }) => action === "read-draft" && id !== "secret",
      logger: false,
    })
    cleanup.push(() => scoped.dispose())
    const actions = createContentConsoleActions({ default: scoped })
    for (const input of [{}, { collection: "posts" }]) {
      const listed = await actions.sessions(input, reader)
      expect(listed.sessions.map(entry => entry.id)).toEqual(["hello"])
      expect(JSON.stringify(listed)).not.toMatch(/secret/i)
    }
  })

  it("stays editable when the Database has no sessions table", async () => {
    const { actions } = await setup()
    const presence = await actions.session({ collection: "posts", id: "hello", session: tabA, action: "acquire" }, editor)
    expect(presence).toMatchObject({ available: false, editing: true, holder: null, sessions: [] })
    expect(presence.reason).toContain("contentSessionsSchema")
    await expect(actions.sessions({}, editor)).resolves.toMatchObject({ available: false, sessions: [] })
    await expect(actions.save({ ...hello, session: tabA }, editor)).resolves.toMatchObject({ id: "hello" })
  })
})

describe("Content Console tenants", { timeout: 30_000 }, () => {
  const editorOf = (tenant: string) => ({ user: { id: `editor-${tenant}` }, tenant })

  async function tenanted(tenants = true) {
    const content = defineContent({
      workspace: await historyWorkspace({ sessions: true }),
      ...tenants ? { tenants: true as const } : {},
      collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) },
      authorize: ({ user, tenant }) => user?.id === (tenant === null ? "base-editor" : `editor-${tenant}`),
      logger: false,
    })
    cleanup.push(() => content.dispose())
    return { actions: createContentConsoleActions({ default: content }), content }
  }

  it("limits tenant authorization to three checks and drains them before retry", async () => {
    let active = 0
    let peak = 0
    let offline = true
    const content = defineContent({
      workspace: await historyWorkspace({ sessions: true }),
      tenants: true,
      collections: Object.fromEntries(["posts", "notes", "pages", "news"].map(name =>
        [name, documents({ path: `${name}/*.md`, fields: { title: z.string() } })])),
      async authorize({ collection }) {
        peak = Math.max(peak, ++active)
        try {
          if (offline && collection === "posts") throw new Error("Policy offline")
          await new Promise<void>(resolve => setImmediate(resolve))
          return true
        }
        finally {
          active--
        }
      },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    const actions = createContentConsoleActions({ default: content })
    await expect(actions.collections(editorOf("a"))).rejects.toThrow("Policy offline")
    expect(active).toBe(0)
    offline = false
    expect(await actions.collections(editorOf("a"))).toHaveLength(4)
    expect(peak).toBe(3)

    await content.tenant("a").collection("posts").save("one", { data: { title: "One" } })
    await content.tenant("b").collection("posts").save("one", { data: { title: "One" } })
    offline = true
    await expect(actions.tenants?.(reader)).rejects.toThrow("Policy offline")
    expect(active).toBe(0)
    offline = false
    expect([...await actions.tenants?.(reader) ?? []].sort()).toEqual(["a", "b"])
    expect(peak).toBe(3)
  })

  it("lists the tenants that the user may read", async () => {
    const { actions, content } = await tenanted()
    await content.tenant("a").collection("posts").save("one", { data: { title: "One" } })
    await content.tenant("b").collection("posts").save("one", { data: { title: "One" } })
    expect(await actions.tenants?.({ user: { id: "editor-a" } })).toEqual(["a"])
    expect(await actions.tenants?.({ user: null })).toEqual([])
  })

  it("runs each action in the picked tenant and nowhere else", async () => {
    const { actions, content } = await tenanted()
    const a = editorOf("a")
    const saved = await actions.save({ collection: "posts", id: "hello", data: { title: "In a" }, body: "", ifDigest: null }, a)
    expect(await content.tenant("a").collection("posts").get("hello", { ref: "draft" })).toMatchObject({ data: { title: "In a" } })
    expect(await content.tenant("b").collection("posts").get("hello", { ref: "draft" })).toBeNull()
    expect(await content.base.collection("posts").get("hello", { ref: "draft" })).toBeNull()
    expect((await actions.list({ collection: "posts" }, a)).items.map(item => item.id)).toEqual(["hello"])
    await actions.publish({ collection: "posts", expect: [{ id: "hello", digest: saved.digest }] }, a)
    expect(await content.tenant("a").collection("posts").get("hello", { ref: "published" })).toMatchObject({ data: { title: "In a" } })
    await actions.remove({ collection: "posts", id: "hello", ifDigest: saved.digest }, a)
    expect(await actions.trash({}, a)).toMatchObject({ entries: [{ collection: "posts", id: "hello" }] })
    await expect(actions.restore({ collection: "posts", id: "hello", ifDigest: null }, a)).resolves.toMatchObject({ id: "hello", state: "published" })
    expect(await actions.get({ collection: "posts", id: "hello" }, editorOf("b"))).toBeNull()
    expect(await actions.collections({ user: { id: "base-editor" } })).toHaveLength(1)
    expect(await actions.collections({ user: { id: "editor-a" } })).toEqual([])
  })

  it("refuses a tenant that the user cannot read, an invalid id, and a tenant on an app without tenants", async () => {
    const { actions } = await tenanted()
    await expect(failure(actions.list({ collection: "posts" }, { user: { id: "editor-a" }, tenant: "b" }))).resolves.toMatchObject({ status: 403, code: "CONTENT_FORBIDDEN" })
    await expect(failure(actions.collections({ user: { id: "editor-a" }, tenant: "b" }))).resolves.toMatchObject({ status: 403 })
    await expect(failure(actions.list({ collection: "posts" }, { user: { id: "editor-a" }, tenant: "Not a tenant" }))).resolves.toMatchObject({ status: 400, code: "CONTENT_TENANT_ID_INVALID" })
    const plain = await tenanted(false)
    await expect(failure(plain.actions.list({ collection: "posts" }, editorOf("a")))).resolves.toMatchObject({ status: 400, code: "CONTENT_TENANTS_UNDEFINED" })
    expect(await plain.actions.tenants?.({ user: { id: "editor-a" } })).toEqual([])
  })
})

describe("Content Console locales", { timeout: 30_000 }, () => {
  async function localized() {
    const content = defineContent({
      workspace: await historyWorkspace({ sessions: true }),
      collections: {
        docs: documents({ path: "docs/{locale}/**/*.md", locales: ["en", "es"], url: "/docs/:id", fields: { title: z.string().min(1) } }),
        posts: documents({ path: "posts/*.md", fields: { title: z.string() } }),
      },
      authorize: roles,
      logger: false,
    })
    cleanup.push(() => content.dispose())
    return { actions: createContentConsoleActions({ default: content }), content }
  }
  const guide = { collection: "docs", id: "guide", data: { title: "Guide" }, body: "Hello.\n", ifDigest: null }

  it("opens a missing translation as the source version and saves it in its locale", async () => {
    const { actions, content } = await localized()
    const collections = await actions.collections(editor)
    expect(collections.find(entry => entry.name === "docs")).toMatchObject({ locales: ["en", "es"], paths: ["docs/en/**/*.md"] })
    expect(collections.find(entry => entry.name === "posts")).not.toHaveProperty("locales")

    const source = await actions.save(guide, editor)
    expect(source).toMatchObject({ locale: "en", state: "draft", translations: { es: "missing" } })
    const missing = await actions.get({ collection: "docs", id: "guide", locale: "es" }, editor)
    expect(missing).toMatchObject({ locale: "en", fallback: true, digest: source.digest, data: { title: "Guide" }, translations: { es: "missing" } })
    expect(missing).not.toHaveProperty("state")
    expect(await actions.raw({ collection: "docs", id: "guide", locale: "es" }, editor)).toBeNull()

    await actions.session({ collection: "docs", id: "guide", session: "console-tab-source", action: "acquire" }, editor)
    const translated = await actions.save({ ...guide, data: { title: "Guía" }, body: "Hola.\n", locale: "es", session: "console-tab-es" }, writer)
    expect(translated).toMatchObject({ locale: "es", path: "docs/es/guide.md", state: "draft", url: "/es/docs/guide", translations: { es: "current" } })
    expect(translated).not.toHaveProperty("fallback")
    expect((await content.collection("docs").get("guide", { ref: "draft", locale: "es" }))?.derivedFrom).toEqual({ path: "docs/en/guide.md", digest: expect.stringMatching(/^sha256-/) })
    expect((await actions.raw({ collection: "docs", id: "guide", locale: "es" }, editor))?.text).toContain("Hola.")
    await expect(actions.get({ collection: "docs", id: "guide" }, editor)).resolves.toMatchObject({ data: { title: "Guide" }, translations: { es: "current" } })

    await actions.save({ ...guide, data: { title: "Guide v2" }, ifDigest: source.digest, session: "console-tab-source" }, editor)
    await expect(actions.get({ collection: "docs", id: "guide", locale: "es" }, editor)).resolves.toMatchObject({ data: { title: "Guía" }, translations: { es: "stale" } })
    expect((await actions.list({ collection: "docs" }, editor)).items).toMatchObject([{ id: "guide", translations: { es: "stale" } }])
    expect((await actions.revisions({ collection: "docs", id: "guide", locale: "es" }, editor)).revisions.map(revision => revision.action)).toEqual(["save"])
  })

  it("records the source version the editor showed, keeps a stale translation stale, and marks it up to date on request", async () => {
    const { actions } = await localized()
    const a = await actions.save(guide, editor)
    const shown = await actions.get({ collection: "docs", id: "guide", locale: "es" }, editor)
    expect(shown).toMatchObject({ fallback: true, source: { path: "docs/en/guide.md", digest: expect.stringMatching(/^sha256-[0-9a-f]{64}$/) } })
    await actions.save({ ...guide, data: { title: "Guide B" }, ifDigest: a.digest }, editor)
    const first = await actions.save({ ...guide, data: { title: "Guía A" }, locale: "es", sourceDigest: shown!.source!.digest }, editor)
    expect(first).toMatchObject({ locale: "es", translations: { es: "stale" } })

    const edited = await actions.save({ ...guide, data: { title: "Guía A, sin errata" }, ifDigest: first.digest, locale: "es" }, editor)
    expect(edited).toMatchObject({ translations: { es: "stale" } })

    const current = await actions.get({ collection: "docs", id: "guide" }, editor)
    expect(current).toMatchObject({ data: { title: "Guide B" }, source: { path: "docs/en/guide.md" } })
    const marked = await actions.save({ ...guide, data: { title: "Guía B" }, ifDigest: edited.digest, locale: "es", sourceDigest: current!.source!.digest }, editor)
    expect(marked).toMatchObject({ translations: { es: "current" } })
    expect(await failure(actions.save({ ...guide, ifDigest: current!.digest, sourceDigest: current!.source!.digest }, editor))).toMatchObject({ status: 400 })
  })

  it("publishes, restores, and removes a translation in its locale", async () => {
    const { actions, content } = await localized()
    const source = await actions.save(guide, editor)
    const translated = await actions.save({ ...guide, data: { title: "Guía" }, locale: "es" }, editor)
    await actions.publish({ collection: "docs", expect: [{ id: "guide", digest: translated.digest, locale: "es" }] }, editor)
    expect(await content.collection("docs").status("guide", { locale: "es" })).toMatchObject({ state: "published" })
    expect(await content.collection("docs").status("guide")).toMatchObject({ state: "draft", draft: source.digest })

    const edited = await actions.save({ ...guide, data: { title: "Guía 2" }, ifDigest: translated.digest, locale: "es" }, editor)
    const { revisions } = await actions.revisions({ collection: "docs", id: "guide", locale: "es" }, editor)
    const first = revisions.find(revision => revision.ref === "draft" && revision.id !== edited.revision)!
    await expect(actions.restore({ collection: "docs", id: "guide", revision: first.id, ifDigest: edited.digest, locale: "es" }, editor)).resolves.toMatchObject({ locale: "es", data: { title: "Guía" } })
    const restored = await actions.get({ collection: "docs", id: "guide", locale: "es" }, editor)
    await actions.remove({ collection: "docs", id: "guide", ifDigest: restored!.digest, locale: "es" }, editor)
    await expect(actions.get({ collection: "docs", id: "guide", locale: "es" }, editor)).resolves.toMatchObject({ fallback: true, state: "deleted" })
    await expect(actions.get({ collection: "docs", id: "guide" }, editor)).resolves.toMatchObject({ digest: source.digest })
  })

  it("keeps edit leases on the source locale and checks the locale", async () => {
    const { actions } = await localized()
    await actions.save(guide, editor)
    const presence = await actions.session({ collection: "docs", id: "guide", session: "console-tab-es", action: "acquire", locale: "es" }, editor)
    expect(presence).toMatchObject({ available: false, editing: true, holder: null })
    await expect(actions.session({ collection: "docs", id: "guide", session: "console-tab-en", action: "acquire" }, writer)).resolves.toMatchObject({ editing: true })
    await expect(actions.session({ collection: "docs", id: "guide", session: "console-tab-en", action: "acquire", locale: "en" }, writer)).resolves.toMatchObject({ available: true, editing: true })

    expect(await failure(actions.session({ collection: "docs", id: "guide", session: "console-tab-fr", action: "report", locale: "fr" }, editor))).toMatchObject({ status: 400 })
    expect(await failure(actions.get({ collection: "docs", id: "guide", locale: "fr" }, editor))).toMatchObject({ status: 400 })
    expect(await failure(actions.get({ collection: "posts", id: "hello", locale: "es" }, editor))).toMatchObject({ status: 400 })
    expect(await failure(actions.schedule({ collection: "docs", at: new Date(Date.now() + 60_000).toISOString(), expect: [{ id: "guide", digest: null, locale: "es" }] }, editor))).toMatchObject({ status: 400 })
  })

  it("reports session draft digest without calling collection.status()", async () => {
    const workspace = await historyWorkspace({ sessions: true })
    const { actions, content } = await setup(workspace)
    const posts = content.collection("posts")
    const statusSpy = vi.spyOn(posts, "status")

    const before = await actions.session({ collection: "posts", id: "hello", session: "console-tab-001", action: "report", kind: "view" }, editor)
    expect(before.digest).toBeNull()
    expect(statusSpy).not.toHaveBeenCalled()

    const saved = await actions.save(hello, editor)
    statusSpy.mockClear()
    const afterSave = await actions.session({ collection: "posts", id: "hello", session: "console-tab-001", action: "report", kind: "view" }, editor)
    expect(afterSave.digest).toBe(saved.digest)
    expect(statusSpy).not.toHaveBeenCalled()

    await actions.remove({ collection: "posts", id: "hello", ifDigest: saved.digest }, editor)
    statusSpy.mockClear()
    const afterRemove = await actions.session({ collection: "posts", id: "hello", session: "console-tab-001", action: "report", kind: "view" }, editor)
    expect(afterRemove.digest).toBeNull()
    expect(statusSpy).not.toHaveBeenCalled()
  })

  it("scans media references across draft and published without calling collection.get()", async () => {
    const workspace = await historyWorkspace()
    const authorize: ContentAuthorize = context => roles(context) && !(context.user?.role === "reader" && context.id === "secret")
    const { actions, content } = await setup(workspace, z.string().min(1), authorize)
    const saved = await actions.save({ ...hello, body: "![Hero](/media/hero.webp)\n" }, editor)
    await actions.save({ ...hello, id: "secret", body: "![Hero](/media/hero.webp)\n" }, editor)
    await actions.publish({ collection: "posts", expect: [{ id: "hello", digest: saved.digest }] }, editor)
    await actions.save({ ...hello, id: "draft-only", body: "![Draft](/media/draft.webp)\n" }, editor)

    const posts = content.collection("posts")
    const getSpy = vi.spyOn(posts, "get")
    const { references } = await actions.references({ pathnames: ["/media/hero.webp", "/media/draft.webp"] }, reader)

    expect(getSpy).not.toHaveBeenCalled()
    expect(references["/media/hero.webp"]).toEqual([{ collection: "posts", id: "hello", title: "Hello", refs: ["draft", "published"] }])
    expect(references["/media/draft.webp"]).toEqual([{ collection: "posts", id: "draft-only", title: "Hello", refs: ["draft"] }])
  })
})

describe("Content Console section", () => {
  async function entryFor(source: string): Promise<boolean> {
    const root = await temporaryRoot()
    await mkdir(join(root, "server"))
    await writeFile(join(root, "server/content.ts"), source)
    const entry = await contentConsoleSection.entry({ projectRoot: root })
    if (entry !== undefined) expect(entry).toBe(join(root, "server/content.ts"))
    return entry !== undefined
  }

  it("shows whether a tenant's document comes from the base, overrides it, or hides it", async () => {
    const content = defineContent({
      workspace: await historyWorkspace(),
      tenants: { resolve: ({ request }) => request.headers.get("x-site") },
      collections: { pages: documents({ path: "pages/*.md", fields: { title: z.string(), summary: z.string().optional() }, tenants: "override" }) },
      authorize: roles,
      logger: false,
    })
    cleanup.push(() => content.dispose())
    const actions = createContentConsoleActions({ default: content })
    const base = content.base.collection("pages")
    await base.save("about", { data: { title: "Base about" } })
    await base.save("contact", { data: { title: "Base contact" } })
    await content.base.publish()
    const a = content.tenant("a").collection("pages")
    await a.save("about", { data: { title: "About a" } })
    await a.save("team", { data: { title: "Team of a" } })
    await a.remove("contact")
    await base.save("about", { data: { title: "Base about", summary: "New summary" } })
    await content.base.publish()
    const request = new Request("https://a.test/", { headers: { "x-site": "a" } })
    const inA = <T>(work: () => T | Promise<T>) => contentTenantRequests(content).run(request, async () => await work())

    expect(await inA(() => actions.get({ collection: "pages", id: "about" }, editor))).toMatchObject({ origin: "override", baseChanged: true })
    const page = await inA(() => actions.list({ collection: "pages" }, editor))
    expect(page.items.map(({ id, origin, baseChanged }) => ({ id, origin, baseChanged }))).toEqual([
      { id: "about", origin: "override", baseChanged: true },
      { id: "team", origin: "own", baseChanged: undefined },
    ])
    const deleted = await inA(() => actions.list({ collection: "pages", state: "deleted" }, editor))
    expect(deleted.items.find(item => item.id === "contact")).toMatchObject({ origin: "base", hidden: true })
  })

  it("names the fix for scheduled publishes when no Schedule Definition calls publishDue()", async () => {
    const root = await temporaryRoot()
    await writeFile(join(root, "content.ts"), `import { defineContent } from "vite-hub/content"\nexport default defineContent({ collections: {} })\n`)
    const schedule = async (name: string, source: string) => {
      const file = join(root, `${name}.ts`)
      await writeFile(file, source)
      return file
    }
    const runner = await schedule("publish", `import { defineSchedule } from "vite-hub/schedule"\nimport content from "../content"\nexport default defineSchedule({ cron: "* * * * *", run: () => content.publishDue() })\n`)
    const optional = await schedule("optional", `import site from "~~/server/content"\nexport default defineSchedule({ cron: "* * * * *", async run() { await site?.["publishDue"]({ now: new Date() }) } })\n`)
    const comment = await schedule("comment", `// TODO: call content.publishDue() here\nexport default defineSchedule({ cron: "0 * * * *", run: () => "publishDue" })\n`)
    const other = await schedule("other", `export default defineSchedule({ cron: "0 * * * *", run: () => cleanup() })\n`)
    await expect(findContentPublishRunner([other, comment, runner])).resolves.toBe(runner)
    await expect(findContentPublishRunner([optional])).resolves.toBe(optional)
    await expect(findContentPublishRunner([other, comment, join(root, "missing.ts")])).resolves.toBeUndefined()

    const inspect = contentConsoleSection.inspect!
    await expect(inspect({ projectRoot: root, schedules: [other, runner] }, join(root, "content.ts"))).resolves.toEqual({})
    await expect(inspect({ projectRoot: root, schedules: [other] }, join(root, "content.ts"))).resolves.toEqual({
      schedule: { message: "Nothing publishes scheduled documents. Add a Schedule Definition that calls `content.publishDue()`.", docs: "https://vitehub.dev/docs/content/scheduling#run-due-schedules" },
    })
    await expect(inspect({ projectRoot: root }, join(root, "content.ts"))).resolves.toMatchObject({ schedule: { message: expect.stringContaining("Enable Schedule") } })
  })

  it("does not ask for a schedule runner when the caller says the store cannot schedule", async () => {
    const root = await temporaryRoot()
    const file = join(root, "content.ts")
    await writeFile(file, `import { defineContent } from "vite-hub/content"\nexport default defineContent({ workspace: "site" })\n`)

    const inspect = contentConsoleSection.inspect!
    await expect(inspect({ projectRoot: root, scheduling: false }, file)).resolves.toEqual({})
    await expect(inspect({ projectRoot: root, schedules: [], scheduling: false }, file)).resolves.toEqual({})
    await expect(inspect({ projectRoot: root, scheduling: true }, file)).resolves.toMatchObject({ schedule: { message: expect.stringContaining("Enable Schedule") } })
  })

  it("shows the section only when server/content.ts defines document collections", async () => {
    await expect(contentConsoleSection.entry({ projectRoot: await temporaryRoot() })).resolves.toBeUndefined()
    const imports = `import { defineContent } from "vite-hub/content"\nimport { documents } from "vite-hub/content/collections"\n`
    await expect(entryFor(`${imports}export default defineContent({ workspace: "site", collections: { posts: documents({ path: "posts/*.md", fields: {} }) } })\n`)).resolves.toBe(true)
    await expect(entryFor(`${imports}export default defineContent({ source: "content" })\n`)).resolves.toBe(false)
    await expect(entryFor(`${imports}export default defineContent()\n`)).resolves.toBe(false)
    await expect(entryFor(`${imports}export default defineContent({ workspace: "site", collections: {} })\n`)).resolves.toBe(false)
    await expect(entryFor(`import { defineContent as define } from "@vite-hub/content"\nconst options = { sources: {} }\nconst content = define(options)\nexport default content\n`)).resolves.toBe(false)
    await expect(entryFor(`${imports}const collections = { posts: documents({ path: "posts/*.md", fields: {} }) }\nexport default defineContent({ workspace: "site", collections } satisfies object)\n`)).resolves.toBe(true)
    await expect(entryFor(`${imports}import { collections } from "./collections"\nexport default defineContent({ workspace: "site", collections })\n`)).resolves.toBe(true)
    await expect(entryFor(`${imports}import { options } from "./options"\nexport default defineContent({ ...options })\n`)).resolves.toBe(true)
    await expect(entryFor(`import { createContent } from "./create"\nexport default createContent()\n`)).resolves.toBe(true)
    expect(contentConsoleSection).toMatchObject({ id: "content", view: { kind: "document-editor" }, actions: { module: ownModule(import.meta.url, "runtime/console"), export: "createContentConsoleActions" } })
    expect(contentConsoleSection.pages).toEqual([
      { id: "dashboard", label: "Overview", icon: "i-lucide-layout-dashboard", index: true, view: { kind: "document-dashboard" } },
      { id: "settings", label: "Settings", icon: "i-lucide-settings-2", group: "Manage", view: { kind: "document-settings" } },
      { id: "trash", label: "Trash", icon: "i-lucide-trash-2", group: "Manage", view: { kind: "document-trash" } },
      { id: "media", label: "Media", icon: "i-lucide-image", group: "Manage", requires: ["blob"], view: { kind: "media-library" } },
    ])
  })
})
