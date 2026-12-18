import { afterEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { openWorkspaceFiles } from "@vite-hub/workspace/internal/files"

import { documents, singleton } from "../src/collections.ts"
import { contentTrashRef, defineContent } from "../src/index.ts"
import { historyWorkspace } from "./history-workspace.ts"

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  vi.useRealTimers()
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

const fields = { title: z.string() }

async function setup(options: { failDraftCommits?: () => boolean } = {}) {
  const workspace = await historyWorkspace(cleanup, {
    wrap: (store) => {
      const commit = store.history.commit.bind(store.history)
      store.history.commit = async (input) => {
        if (input.ref === "draft" && options.failDraftCommits?.()) throw new Error("The Database is not reachable.")
        return await commit(input)
      }
    },
  })
  const content = defineContent({
    workspace,
    collections: {
      posts: documents({ path: "posts/*.md", fields }),
      docs: documents({ path: "docs/{locale}/*.md", locales: ["en", "es"], fields }),
      settings: singleton({ path: "settings.json", fields }),
    },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  return { content, workspace, posts: content.collection("posts"), docs: content.collection("docs"), settings: content.collection("settings") }
}

describe("trash", () => {
  it("lists a published deletion and restores it as a draft without a revision", async () => {
    const { content, workspace, posts } = await setup()
    const saved = await posts.save("hello", { data: { title: "Hello" }, body: "Hi.\n" })
    const text = (await posts.raw("hello", { ref: "draft" }))!.text
    await content.publish({ expect: [{ collection: "posts", id: "hello", digest: saved.digest }] })
    const held = await content.head("draft")

    await posts.remove("hello", { metadata: { author: { id: "ada" } } })
    expect(await posts.trash()).toEqual([{
      collection: "posts", id: "hello", path: "posts/hello.md", revision: held, published: true, removedAt: expect.any(String), metadata: { author: { id: "ada" } },
    }])

    await content.publish({ expect: [{ collection: "posts", id: "hello", digest: null }] })
    expect(await posts.status("hello")).toBeNull()
    expect(await openWorkspaceFiles(workspace as never).history.head({ ref: contentTrashRef })).toMatchObject({ ref: contentTrashRef })
    expect(await content.trash()).toMatchObject([{ collection: "posts", id: "hello" }])

    const restored = await posts.restore("hello")
    expect(restored).toMatchObject({ id: "hello", digest: saved.digest, data: { title: "Hello" } })
    expect((await posts.raw("hello", { ref: "draft" }))!.text).toBe(text)
    expect(await posts.status("hello")).toMatchObject({ state: "draft", draft: saved.digest, published: null })
    expect(await content.trash()).toEqual([])
    expect(await content.purgeTrash({ olderThan: "0s" })).toEqual([])
  })

  it("purges one document, after which restore answers CONTENT_NOT_IN_TRASH", async () => {
    const { posts } = await setup()
    await posts.save("hello", { data: { title: "Hello" }, body: "" })
    await posts.remove("hello")
    const [entry] = await posts.trash()
    expect(entry).toMatchObject({ id: "hello", published: false })

    await posts.purge("hello")
    expect(await posts.trash()).toEqual([])
    await expect(posts.restore("hello")).rejects.toMatchObject({ code: "CONTENT_NOT_IN_TRASH" })
    await expect(posts.purge("hello")).rejects.toMatchObject({ code: "CONTENT_NOT_IN_TRASH" })
    expect(await posts.restore("hello", entry!.revision)).toMatchObject({ data: { title: "Hello" } })
  })

  it("lists nothing when the delete commit fails", async () => {
    let failing = false
    const { content, posts } = await setup({ failDraftCommits: () => failing })
    await posts.save("hello", { data: { title: "Hello" }, body: "" })

    failing = true
    await expect(posts.remove("hello")).rejects.toThrow("The Database is not reachable.")
    failing = false
    expect(await posts.get("hello", { ref: "draft" })).toMatchObject({ id: "hello" })
    expect(await content.trash()).toEqual([])
    await expect(posts.restore("hello")).rejects.toMatchObject({ code: "CONTENT_NOT_IN_TRASH" })
  })

  it("purges only records older than the given duration", async () => {
    const { content, posts } = await setup()
    await posts.save("old", { data: { title: "Old" }, body: "" })
    await posts.save("new", { data: { title: "New" }, body: "" })
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() - 40 * 24 * 60 * 60_000 })
    await posts.remove("old")
    vi.useRealTimers()
    await posts.remove("new")

    expect(await content.purgeTrash({ olderThan: "30d" })).toMatchObject([{ collection: "posts", id: "old" }])
    expect(await content.trash()).toMatchObject([{ collection: "posts", id: "new" }])
  })

  it("keeps one record per locale and a singleton record", async () => {
    const { content, docs, settings } = await setup()
    await docs.save("intro", { data: { title: "Intro" }, body: "" })
    await docs.save("intro", { data: { title: "Intro ES" }, body: "" }, { locale: "es" })
    await settings.save({ data: { title: "Site" } })
    await docs.remove("intro", { locale: "es" })
    await settings.remove()

    expect(await content.trash()).toMatchObject([
      { collection: "docs", id: "intro", locale: "es", path: "docs/es/intro.md" },
      { collection: "settings", id: "settings", path: "settings.json" },
    ])
    await expect(docs.restore("intro")).rejects.toMatchObject({ code: "CONTENT_NOT_IN_TRASH" })
    expect(await docs.restore("intro", { locale: "es" })).toMatchObject({ data: { title: "Intro ES" } })
    expect(await settings.restore()).toMatchObject({ data: { title: "Site" } })
    expect(await content.trash()).toEqual([])
  })

  it("keeps restore(id, revision) as it was", async () => {
    const { content, posts } = await setup()
    await posts.save("hello", { data: { title: "One" }, body: "" })
    const first = await content.head("draft")
    await posts.save("hello", { data: { title: "Two" }, body: "" })
    expect(await posts.restore("hello", first!)).toMatchObject({ data: { title: "One" } })
  })

  it("answers CONTENT_NOT_IN_TRASH for an id that was saved again, and keeps the newest removal", async () => {
    const { content, posts } = await setup()
    await posts.save("hello", { data: { title: "One" }, body: "" })
    await posts.remove("hello")
    await posts.save("hello", { data: { title: "Two" }, body: "" })

    expect(await content.trash()).toEqual([])
    await expect(posts.restore("hello")).rejects.toMatchObject({ code: "CONTENT_NOT_IN_TRASH" })
    await posts.remove("hello")
    expect(await posts.restore("hello")).toMatchObject({ data: { title: "Two" } })
  })

  it("drops the record when a document comes back by revision, so a later rename does not list it", async () => {
    const { content, posts } = await setup()
    await posts.save("a", { data: { title: "A" }, body: "" })
    await posts.remove("a")
    const [entry] = await posts.trash()
    await posts.restore("a", entry!.revision)
    await posts.rename("a", "b")

    expect(await content.trash()).toEqual([])
    await expect(posts.restore("a")).rejects.toMatchObject({ code: "CONTENT_NOT_IN_TRASH" })
  })

  it("drops the record of a delete whose draft commit failed", async () => {
    let failing = false
    const { content, posts } = await setup({ failDraftCommits: () => failing })
    await posts.save("a", { data: { title: "A" }, body: "" })
    failing = true
    await expect(posts.remove("a")).rejects.toThrow("The Database is not reachable.")
    failing = false
    await posts.rename("a", "b")

    expect(await content.trash()).toEqual([])
  })

  it("lists, restores and purges a singleton, and rejects another id", async () => {
    const { settings } = await setup()
    await settings.save({ data: { title: "Site" } })
    await settings.remove()
    expect(await settings.trash()).toMatchObject([{ id: "settings" }])

    await expect(settings.purge("other")).rejects.toMatchObject({ code: "CONTENT_SINGLETON_ID_MISMATCH" })
    await settings.purge()
    expect(await settings.trash()).toEqual([])
    await expect(settings.restore()).rejects.toMatchObject({ code: "CONTENT_NOT_IN_TRASH" })
  })
})
