import { afterEach, describe, expect, it } from "vitest"
import { z } from "zod"

import { documents } from "../src/collections.ts"
import { defineContent } from "../src/index.ts"
import { historyWorkspace } from "./history-workspace.ts"

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

const fields = { title: z.string().min(1) }
const hello = { data: { title: "Hello" }, body: "# Hello\n" }

async function setup() {
  const workspace = await historyWorkspace(cleanup)
  const content = defineContent({
    workspace,
    collections: {
      posts: documents({ path: "posts/*.md", url: "/blog/:id", fields }),
      docs: documents({ path: "docs/{locale}/*.md", locales: ["en", "es"], fields }),
    },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  return { content, docs: content.collection("docs"), posts: content.collection("posts") }
}

describe("collection.rename()", () => {
  it("moves the draft in one revision and publishes the move as a rename", async () => {
    const { content, posts } = await setup()
    const saved = await posts.save("hello", hello)
    await content.publish({ expect: [{ collection: "posts", id: "hello", digest: saved.digest }] })

    const renamed = await posts.rename("hello", "hi")
    expect(renamed).toMatchObject({ id: "hi", path: "posts/hi.md", digest: saved.digest, url: "/blog/hi", data: { title: "Hello" } })
    expect(await posts.get("hello", { ref: "draft" })).toBeNull()
    expect(await posts.get("hello")).toMatchObject({ url: "/blog/hello" })
    expect(await content.resolve("/blog/hello")).toEqual({ collection: "posts", id: "hello" })

    const [revision] = (await content.revisions("posts", "hi")).revisions
    expect(revision).toMatchObject({
      message: "Rename posts/hello to posts/hi",
      metadata: { content: { action: "rename", documents: [{ collection: "posts", id: "hi", renamedFrom: "hello" }, { collection: "posts", id: "hello" }] } },
    })
    expect(await posts.status()).toEqual([
      { collection: "posts", id: "hello", state: "deleted", draft: null, published: saved.digest, renamedTo: "hi" },
      { collection: "posts", id: "hi", state: "draft", draft: saved.digest, published: null, renamedFrom: "hello" },
    ])

    const published = await content.publish({ expect: [{ collection: "posts", id: "hello", digest: null }, { collection: "posts", id: "hi", digest: saved.digest }] })
    expect(published.documents).toEqual([
      { collection: "posts", id: "hello", change: "delete" },
      { collection: "posts", id: "hi", change: "add", renamedFrom: "hello" },
    ])
    expect(await posts.get("hello")).toBeNull()
    expect(await posts.get("hi")).toMatchObject({ url: "/blog/hi" })
    expect((await content.revisions("posts", "hi", { ref: "published" })).revisions).toHaveLength(2)
  })

  it("renames every locale and keeps the translations current", async () => {
    const { content, docs } = await setup()
    await docs.save("intro", hello)
    await docs.save("intro", { data: { title: "Hola" }, body: "# Hola\n" }, { locale: "es" })

    await docs.rename("intro", "start")
    expect(await docs.get("intro", { ref: "draft" })).toBeNull()
    expect(await docs.get("intro", { ref: "draft", locale: "es" })).toBeNull()
    expect(await docs.get("start", { ref: "draft", locale: "es" })).toMatchObject({ path: "docs/es/start.md", data: { title: "Hola" }, derivedFrom: { path: "docs/en/start.md" } })
    expect(await docs.status("start")).toMatchObject({ state: "draft", translations: { es: "current" } })
    expect((await content.revisions("docs", "start")).revisions[0]).toMatchObject({
      metadata: { content: { action: "rename", documents: [
        { collection: "docs", id: "start", locale: "en", renamedFrom: "intro" },
        { collection: "docs", id: "start", locale: "es", renamedFrom: "intro" },
        { collection: "docs", id: "intro", locale: "en" },
        { collection: "docs", id: "intro", locale: "es" },
      ] } },
    })
    expect((await content.revisions("docs", "start", { locale: "es" })).revisions.map(revision => revision.metadata?.content)).toMatchObject([{ action: "rename" }, { action: "save" }])
  })

  it("refuses an id that a draft or a translation already has", async () => {
    const { docs, posts } = await setup()
    await posts.save("hello", hello)
    await posts.save("hi", hello)
    await expect(posts.rename("hello", "hi")).rejects.toMatchObject({ code: "CONTENT_RENAME_TARGET_EXISTS", fix: expect.stringContaining("another id") })
    await expect(posts.rename("missing", "other")).rejects.toMatchObject({ code: "CONTENT_NOT_FOUND", fix: expect.stringContaining("vitehub content status posts") })
    await expect(posts.rename("hello", "../hi")).rejects.toMatchObject({ code: "CONTENT_DOCUMENT_ID_INVALID" })
    expect(await posts.get("hello", { ref: "draft" })).not.toBeNull()

    await docs.save("intro", hello)
    await docs.save("start", { data: { title: "Hola" } }, { locale: "es" })
    await expect(docs.rename("intro", "start")).rejects.toMatchObject({ code: "CONTENT_RENAME_TARGET_EXISTS" })
  })

  it("refuses while a schedule publishes the old id", async () => {
    const { content, posts } = await setup()
    const saved = await posts.save("hello", hello)
    const schedule = await content.schedule({ at: new Date(Date.now() + 3_600_000), expect: [{ collection: "posts", id: "hello", digest: saved.digest }] })

    await expect(posts.rename("hello", "hi")).rejects.toMatchObject({ code: "CONTENT_RENAME_SCHEDULED", fix: expect.stringContaining("unschedule") })
    await content.unschedule(schedule.id)
    await expect(posts.rename("hello", "hi")).resolves.toMatchObject({ id: "hi" })
  })

  it("lists the revisions of the old id in the history of the new id, across pages", async () => {
    const { content, posts } = await setup()
    await posts.save("hello", hello, { message: "Write hello" })
    await posts.save("hello", { ...hello, body: "# Hello again\n" }, { message: "Edit hello" })
    await posts.save("other", hello, { message: "Write other" })
    await posts.rename("hello", "hi")
    await posts.save("hi", { ...hello, body: "# Hi\n" }, { message: "Edit hi" })

    const all = await content.revisions("posts", "hi")
    expect(all.revisions.map(revision => revision.message)).toEqual(["Edit hi", "Rename posts/hello to posts/hi", "Edit hello", "Write hello"])
    const first = await content.revisions("posts", "hi", { limit: 2 })
    expect(first.revisions.map(revision => revision.message)).toEqual(["Edit hi", "Rename posts/hello to posts/hi"])
    const next = await content.revisions("posts", "hi", { limit: 2, cursor: first.cursor })
    expect(next.revisions.map(revision => revision.message)).toEqual(["Edit hello", "Write hello"])
    expect((await content.revisions("posts", "hello")).revisions.map(revision => revision.message)).toEqual(["Rename posts/hello to posts/hi", "Edit hello", "Write hello"])
  })

  it("renames only over the draft digest in ifDigest", async () => {
    const { posts } = await setup()
    const first = await posts.save("hello", hello)
    const second = await posts.save("hello", { ...hello, body: "# Edited\n" })

    await expect(posts.rename("hello", "hi", { ifDigest: first.digest })).rejects.toMatchObject({
      code: "WORKSPACE_CONFLICT",
      details: { actual: second.digest, expected: first.digest, collection: "posts", id: "hello", ref: "draft" },
    })
    expect(await posts.get("hi", { ref: "draft" })).toBeNull()
    await expect(posts.rename("hello", "hi", { ifDigest: second.digest })).resolves.toMatchObject({ id: "hi", digest: second.digest })
  })

  it("reads and restores an earlier version at the new id", async () => {
    const { content, posts } = await setup()
    const saved = await posts.save("hello", hello)
    await content.publish()
    const published = (await content.revisions("posts", "hello", { ref: "published" })).revisions[0]!
    await posts.rename("hello", "hi")
    await posts.save("hi", { ...hello, body: "New body" })
    await content.publish()
    await expect(posts.get("hi", { revision: saved.revision })).resolves.toMatchObject({ body: hello.body })
    await expect(posts.raw("hi", { revision: published.id })).resolves.toMatchObject({ path: "posts/hello.md" })
    await expect(posts.restore("hi", saved.revision)).resolves.toMatchObject({ path: "posts/hi.md", body: hello.body })
    expect(await posts.get("hello", { ref: "draft" })).toBeNull()
  })

  it("does not report a rename after the destination is removed and reused", async () => {
    const { content, posts } = await setup()
    await posts.save("hello", hello)
    await content.publish()
    await posts.rename("hello", "hi")
    await posts.remove("hi")
    await posts.save("hi", { ...hello, body: "Unrelated" })
    expect((await posts.status("hi"))?.renamedFrom).toBeUndefined()
    expect((await content.publish()).documents.every(document => document.renamedFrom === undefined)).toBe(true)
  })
})
