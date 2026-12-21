import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createClient } from "@libsql/client"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import { H3 } from "h3"
import * as v from "valibot"
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest"
import { z } from "zod"

import { isWorkspaceConflict, registerWorkspacePlugin } from "@vite-hub/workspace"
import { openWorkspaceFiles } from "@vite-hub/workspace/internal/files"
import { createBlobDatabaseWorkspaceStore } from "@vite-hub/workspace/blob-database"
import { registerWorkspace } from "@vite-hub/workspace/test"
import { defineCollectionHandler } from "@vite-hub/source/server"

import { createBlobStorage } from "../../blob/src/storage.ts"
import { createDriver } from "../../blob/src/drivers/fs.ts"
import { file as blobFile, image as blobImage } from "@vite-hub/blob"
import { documents, optional, singleton } from "../src/collections.ts"
import { editMarkdownFile } from "../src/frontmatter.ts"
import { defineContent, file, image, renderContentHtml, seo } from "../src/index.ts"

import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { ContentAuthorize, ContentDocument } from "../src/index.ts"

const migration = await readFile(new URL("../../workspace/test/fixtures/history.sql", import.meta.url), "utf8")
const cleanup: Array<() => Promise<void> | void> = []
let workspaces = 0

afterEach(async () => {
  vi.restoreAllMocks()
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

async function historyWorkspace(beforeBatch?: (database: ReturnType<typeof drizzle>, fresh: () => ReturnType<typeof createBlobDatabaseWorkspaceStore>) => void) {
  const root = await mkdtemp(join(tmpdir(), "vitehub-content-"))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const client = createClient({ url: `file:${join(root, "history.sqlite")}` })
  cleanup.push(() => client.close())
  const database = drizzle({ client: client })
  for (const statement of migration.split(";").filter(statement => statement.trim())) await database.run(sql.raw(statement))
  const blob = createBlobStorage(createDriver({ driver: "fs", base: join(root, "objects") }))
  const name = `site-${++workspaces}`
  beforeBatch?.(database, () => createBlobDatabaseWorkspaceStore({ blob, database, workspace: name }))
  registerWorkspace(name, { store: createBlobDatabaseWorkspaceStore({ blob, database, workspace: name }) })
  return name
}

const fields = {
  title: z.string().min(1),
  date: z.coerce.date(),
  tags: z.array(z.string()).default([]),
  summary: optional(v.string()),
}

async function setup(options: { authorize?: ContentAuthorize } = {}) {
  const workspace = await historyWorkspace()
  const content = defineContent({
    workspace,
    collections: {
      posts: documents({ path: "posts/**/*.md", fields }),
    },
    authorize: options.authorize,
    logger: false,
  })
  cleanup.push(() => content.dispose())
  return { content, posts: content.collection("posts"), workspace }
}

const hello = { data: { title: "Hello", date: "2026-10-14", tags: ["vue"] }, body: "# Hello\n\nFirst post.\n" }

async function rejection(promise: Promise<unknown>): Promise<any> {
  try {
    await promise
  }
  catch (error) {
    return error
  }
  throw new Error("Expected the promise to reject.")
}

describe("document collections", { timeout: 30_000 }, () => {
  it("keeps published reads independent of values that a caller changes in a read result", async () => {
    const { content, posts } = await setup()
    await posts.save("hello", hello)
    await content.publish()
    const draft = (await posts.get("hello", { ref: "draft" }))!
    draft.data.tags.push("unreleased")
    draft.nodes?.push(["p", {}, "unreleased"])
    draft.data.date.setFullYear(1999)
    const published = (await posts.get("hello"))!
    expect(published.data.tags).toEqual(["vue"])
    expect(published.data.date.getFullYear()).toBe(2026)
    expect(JSON.stringify(published.nodes)).not.toContain("unreleased")
    published.data.tags.push("again")
    published.nodes?.push(["p", {}, "again"])
    const second = (await posts.get("hello"))!
    expect(second.data.tags).toEqual(["vue"])
    expect(JSON.stringify(second.nodes)).not.toContain("again")
    const page = await posts.list()
    page.items[0]!.data.tags.push("listed")
    expect((await posts.list()).items[0]!.data.tags).toEqual(["vue"])
    expect((await posts.list({ filter: { tags: "listed" } })).total).toBe(0)
    expect((await posts.list({ filter: { tags: "unreleased" } })).total).toBe(0)
    expect((await posts.list({ filter: { tags: "vue" } })).total).toBe(1)
  })

  it("get() returns the parsed nodes that renderContentHtml() renders, on draft and published", async () => {
    const { content, posts } = await setup()
    await posts.save("hello", hello)
    const draft = (await posts.get("hello", { ref: "draft" }))!
    expect(draft.nodes).toEqual(expect.arrayContaining([expect.arrayContaining(["h1"])]))
    expect(await renderContentHtml(draft)).toContain("<p>First post.</p>")
    await content.publish()
    const published = (await posts.get("hello"))!
    expect(await renderContentHtml(published)).toContain(">Hello</h1>")
    const page = await posts.list()
    expect(page.items[0]).not.toHaveProperty("nodes")
    await expect(renderContentHtml(page.items[0]!)).rejects.toMatchObject({ code: "CONTENT_RENDER_NODES_MISSING" })
  })

  it("keeps a first --- line in a body without fields through save, get, and save", async () => {
    const workspace = await historyWorkspace()
    const content = defineContent({ workspace, collections: { notes: documents({ path: "notes/*.md", fields: { summary: optional(v.string()) } }) }, logger: false })
    cleanup.push(() => content.dispose())
    const notes = content.collection("notes")
    const body = "---\n\nFirst paragraph.\n\n---\n\nSecond paragraph.\n"
    const first = await notes.save("rule", { data: {}, body })
    expect(first.body).toBe(body)
    const read = (await notes.get("rule", { ref: "draft" }))!
    expect(read.body).toBe(body)
    const again = await notes.save("rule", { data: read.data, body: read.body }, { ifDigest: read.digest })
    expect(again.digest).toBe(first.digest)
    expect((await notes.get("rule", { ref: "draft" }))!.body).toBe(body)
    const history = openWorkspaceFiles(workspace as never, { mode: "write" }).history
    const head = await history.head({ ref: "draft" })
    await history.commit({ ref: "draft", ifHead: head!.id, changes: { put: { "notes/later.md": "---\n---\nIntro\n---\nMore\n" } } })
    expect((await notes.get("later", { ref: "draft" }))!.body).toBe("Intro\n---\nMore\n")
  })

  it("keeps the untouched frontmatter lines of a hand-written file on save", async () => {
    const { posts, workspace } = await setup()
    const history = openWorkspaceFiles(workspace as never, { mode: "write" }).history
    const text = "---\n# Written by hand\ndate: 2026-10-14\ntitle: 'Hello'\ntags: [vue, \"nuxt\"]\n---\n\nFirst post.\n"
    await history.commit({ ref: "draft", ifHead: null, changes: { put: { "posts/hello.md": text } } })
    const data = { date: "2026-10-14", title: "Hello world", tags: ["vue", "nuxt"] }
    const saved = await posts.save("hello", { data, body: "First post.\n" })
    expect((await posts.raw("hello", { ref: "draft" }))!.text).toBe(text.replace("title: 'Hello'", "title: 'Hello world'"))
    expect((await posts.save("hello", { data, body: "First post.\n" })).digest).toBe(saved.digest)
    const read = (await posts.get("hello", { ref: "draft" }))!
    expect(read.data.date).toBeInstanceOf(Date)
    await posts.save("hello", { data: { ...read.data, summary: "Short", tags: [] }, body: read.body }, { ifDigest: read.digest })
    expect((await posts.raw("hello", { ref: "draft" }))!.text).toBe("---\n# Written by hand\ndate: 2026-10-14\ntitle: 'Hello world'\ntags: []\nsummary: Short\n---\n\nFirst post.\n")
  })

  it("keeps the canonical render of a data file on save", async () => {
    const workspace = await historyWorkspace()
    const content = defineContent({ workspace, collections: { authors: documents({ path: "authors/*.yaml", fields: { name: z.string(), role: optional(v.string()) } }) }, logger: false })
    cleanup.push(() => content.dispose())
    const history = openWorkspaceFiles(workspace as never, { mode: "write" }).history
    await history.commit({ ref: "draft", ifHead: null, changes: { put: { "authors/ada.yaml": "# Written by hand\nrole: 'Founder'\nname: Ada\n" } } })
    await content.collection("authors").save("ada", { data: { name: "Ada Lovelace", role: "Founder" } })
    expect((await content.collection("authors").raw("ada", { ref: "draft" }))!.text).toBe("name: Ada Lovelace\nrole: Founder\n")
  })

  it.each(["\nBody\n", "\n\nBody\n", ""])("keeps the Markdown separator on save (%j)", async (suffix) => {
    const { posts, workspace } = await setup()
    const history = openWorkspaceFiles(workspace as never, { mode: "write" }).history
    const text = `---\ntitle: 'Old'\ndate: 2026-10-14\ntags: []\n---  ${suffix}`
    await history.commit({ ref: "draft", ifHead: null, changes: { put: { "posts/separator.md": text } } })
    const read = (await posts.get("separator", { ref: "draft" }))!
    expect((await posts.save("separator", { data: read.data, body: read.body })).digest).toBe(read.digest)
    await posts.save("separator", { data: { ...read.data, title: "New" }, body: read.body })
    expect((await posts.raw("separator", { ref: "draft" }))!.text).toBe(text.replace("'Old'", "'New'"))
  })

  it.each([
    { key: "count" as const, data: { count: 2, tags: ["old"] }, expected: 2n },
    { key: "tags" as const, data: { count: 1, tags: ["new"] }, expected: new Set(["new"]) },
  ])("saves a changed field with a $key transform", async ({ key, data, expected }) => {
    const workspace = await historyWorkspace()
    const content = defineContent({ workspace, collections: { notes: documents({
      path: "notes/*.md",
      fields: { count: z.coerce.bigint(), tags: z.array(z.string()).transform(tags => new Set(tags)) },
    }) }, logger: false })
    cleanup.push(() => content.dispose())
    const notes = content.collection("notes")
    await notes.save("outputs", { data: { count: 1, tags: ["old"] } })
    await notes.save("outputs", { data })
    expect((await notes.get("outputs", { ref: "draft" }))!.data[key]).toEqual(expected)
  })

  it("saves the intended fields over YAML aliases", async () => {
    const { posts, workspace } = await setup()
    const history = openWorkspaceFiles(workspace as never, { mode: "write" }).history
    const text = "---\ntitle: &text Old\nsummary: *text\ndate: 2026-10-14\n---\nBody\n"
    await history.commit({ ref: "draft", ifHead: null, changes: { put: { "posts/aliases.md": text } } })
    const saved = await posts.save("aliases", { data: { title: "New", summary: "Old", date: "2026-10-14" }, body: "Body\n" })
    expect((await posts.get("aliases", { ref: "draft" }))!.data).toEqual(saved.data)
    expect(saved.data.summary).toBe("Old")
  })

  it("renders a replacement for Markdown with an unresolved YAML alias", () => {
    expect(editMarkdownFile("---\ntitle: *missing\n---\n", { title: "New" }, "")).toBe("---\ntitle: New\n---\n")
  })

  it("renders a body that starts with --- with only the author's thematic break", async () => {
    const workspace = await historyWorkspace()
    const content = defineContent({ workspace, collections: { notes: documents({ path: "notes/*.md", fields: { summary: optional(v.string()) } }) }, logger: false })
    cleanup.push(() => content.dispose())
    const notes = content.collection("notes")
    await notes.save("rule", { data: {}, body: "---\n\n# Rule\n" })
    const rule = (await notes.get("rule", { ref: "draft" }))!
    expect((rule.nodes ?? []).map(node => Array.isArray(node) ? node[0] : node).filter(tag => tag === "hr" || tag === "h1")).toEqual(["hr", "h1"])
    const html = await renderContentHtml(rule)
    expect(html.match(/<hr\b/g)).toHaveLength(1)
    expect(html).toMatch(/<h1\b[^>]*>Rule<\/h1>/)
  })

  it("parses the selected file like a path read and reuses nodes for its digest", async () => {
    const workspace = await historyWorkspace()
    const post = vi.fn()
    const content = defineContent({
      workspace,
      collections: { posts: documents({ path: "posts/**/*.md", fields }) },
      logger: false,
      markdown: {
        preset: false,
        plugins: [{
          name: "subtitle",
          post(state) {
            post()
            if (typeof state.tree.frontmatter.subtitle === "string") state.tree.nodes.unshift(["p", {}, state.tree.frontmatter.subtitle])
          },
        }],
      },
      hooks: { "file:parsed": ({ file }) => {
        if (file && !file.meta.partial) file.nodes.push(["p", {}, "Edited by the team"])
      } },
    })
    cleanup.push(() => content.dispose())
    const posts = content.collection("posts")
    const history = openWorkspaceFiles(workspace as never, { mode: "write" }).history
    const text = "---\ntitle: Hello\ndate: 2026-10-14\nsubtitle: From the file\n---\n\n[link](https://example.test"
    const revision = await history.commit({ ref: "draft", ifHead: null, changes: { put: { "posts/hello.md": text } } })
    await content.publish()
    const path = await content.get("/posts/hello")
    expect(path?.nodes).toContainEqual(["p", {}, "From the file"])
    expect(path?.nodes).toContainEqual(["p", {}, "Edited by the team"])
    post.mockClear()
    const document = await posts.get("hello")
    expect(document?.data).not.toHaveProperty("subtitle")
    expect(document?.nodes).toEqual(path?.nodes)
    expect((await posts.get("hello"))?.nodes).toEqual(path?.nodes)
    expect(post).toHaveBeenCalledTimes(1)

    await posts.save("hello", { ...hello, body: "New draft" })
    const draft = (await posts.get("hello", { ref: "draft" }))!
    expect(await renderContentHtml(draft)).toContain("<p>New draft</p>")
    expect((await posts.get("hello", { revision: revision.id }))?.nodes).toEqual(path?.nodes)
    expect(post).toHaveBeenCalledTimes(2)
  })

  it("saves validated documents to the draft ref and reads them back", async () => {
    const { posts } = await setup()
    const saved = await posts.save("hello", hello, { ifDigest: null })
    expect(saved).toMatchObject({
      collection: "posts",
      id: "hello",
      path: "posts/hello.md",
      body: hello.body,
      data: { title: "Hello", date: new Date("2026-10-14"), tags: ["vue"] },
      digest: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    expect(await posts.get("hello")).toBeNull()
    expect(await posts.get("hello", { ref: "draft" })).toEqual({ ...saved, nodes: expect.any(Array) })
    expect(await posts.status("hello")).toEqual({ collection: "posts", id: "hello", state: "draft", draft: saved.digest, published: null })
  })

  it("stores a draft with invalid fields and returns its issues", async () => {
    const { content, posts } = await setup()
    // @ts-expect-error title must be a string
    const draft = await posts.save("bad", { data: { title: 1, date: "not a date" } })
    expect(draft).toMatchObject({ id: "bad", data: { title: 1, date: "not a date" }, issues: [expect.objectContaining({ field: "title" }), expect.objectContaining({ field: "date" })] })
    expect(await posts.status("bad")).toMatchObject({ state: "draft", issues: 2 })
    expect(await posts.get("bad", { ref: "draft" })).toMatchObject({ issues: [expect.objectContaining({ field: "title" }), expect.objectContaining({ field: "date" })] })
    expect((await posts.list({ ref: "draft" })).items).toEqual([expect.objectContaining({ id: "bad", issues: expect.any(Array) })])
    const error = await rejection(content.publish({ expect: [{ collection: "posts", id: "bad", digest: draft.digest }] }))
    expect(error).toMatchObject({
      code: "CONTENT_INVALID",
      details: { collection: "posts", id: "bad", path: "posts/bad.md", issues: [expect.objectContaining({ field: "title" }), expect.objectContaining({ field: "date" })], documents: [expect.objectContaining({ id: "bad" })] },
    })
    expect(error.message).toContain("- posts/bad: title:")
    expect(error.message).toContain("- posts/bad: date:")
    expect(await posts.get("bad")).toBeNull()
    const fixed = await posts.save("bad", hello, { ifDigest: draft.digest })
    expect(fixed.issues).toBeUndefined()
    expect((await posts.status("bad"))?.issues).toBeUndefined()
    await content.publish({ expect: [{ collection: "posts", id: "bad", digest: fixed.digest }] })
    expect(await posts.get("bad")).toMatchObject({ data: { title: "Hello" } })
  })

  it("names every invalid document when publish() refuses", async () => {
    const { content, posts } = await setup()
    // @ts-expect-error title must be a string
    const first = await posts.save("one", { data: { title: 1, date: "2026-01-01" } })
    const second = await posts.save("two", { data: { title: "Two", date: "nope" } })
    const valid = await posts.save("three", hello)
    const error = await rejection(content.publish({ collection: "posts" }))
    expect(error).toMatchObject({ code: "CONTENT_INVALID", details: { documents: [expect.objectContaining({ id: "one" }), expect.objectContaining({ id: "two" })] } })
    expect(error.message).toContain("2 Content documents have invalid fields")
    expect(await posts.get("three")).toBeNull()
    await expect(content.publish({ expect: [{ collection: "posts", id: "three", digest: valid.digest }] })).resolves.toMatchObject({ documents: [{ id: "three" }] })
    expect([first.issues?.length, second.issues?.length]).toEqual([1, 1])
  })

  it("still rejects what cannot be stored as fields", async () => {
    const { posts } = await setup()
    await expect(rejection(posts.save("bad", null as never))).resolves.toMatchObject({ code: "CONTENT_INVALID" })
    await expect(rejection(posts.save("bad", { data: [] as never }))).resolves.toMatchObject({ code: "CONTENT_INVALID" })
    await expect(rejection(posts.save("bad", { data: { title: "x", date: "2026-01-01", n: 1n } as never }))).resolves.toMatchObject({ code: "CONTENT_INVALID" })
    await expect(rejection(posts.save("bad", { data: { title: "x" }, body: 1 as never }))).resolves.toMatchObject({ code: "CONTENT_INVALID" })
    expect(await posts.status("bad")).toBeNull()
  })

  it("rejects a null body instead of treating it as empty", async () => {
    const { posts } = await setup()
    // @ts-expect-error body must be a string
    await expect(posts.save("null-body", { data: { title: "Null", date: "2026-01-01" }, body: null })).rejects.toMatchObject({
      code: "CONTENT_INVALID",
      details: { issues: [expect.objectContaining({ path: ["body"] })] },
    })
  })

  it("validates every Workspace writer through the plugin hook", async () => {
    const { posts, workspace } = await setup()
    const facade = openWorkspaceFiles(workspace as never, { mode: "write" })
    await expect(facade.fs.writeFile("posts/agent.md" as never, "---\ntitle: 3\n---\nBody")).rejects.toMatchObject({ code: "CONTENT_INVALID" })
    await expect(facade.history.commit({ ref: "published", ifHead: null, changes: { put: { "posts/raw.md": "---\ndate: nope\n---\n" } } }))
      .rejects.toMatchObject({ code: "CONTENT_INVALID", details: { id: "raw" } })
    await facade.history.commit({ ref: "draft", ifHead: null, changes: { put: { "posts/raw.md": "---\ndate: nope\n---\n" } } })
    expect(await posts.get("raw", { ref: "draft" })).toMatchObject({ issues: expect.any(Array) })
    const head = await facade.history.head({ ref: "draft" })
    await expect(facade.history.commit({ ref: "draft", ifHead: head!.id, changes: { put: { "posts/list.md": "---\n- a\n- b\n---\n" } } }))
      .rejects.toMatchObject({ code: "CONTENT_INVALID", details: { id: "list" } })
    await facade.fs.writeFile("notes/free.md" as never, "anything")
    await facade.history.commit({ ref: "draft", ifHead: head!.id, changes: { put: { "posts/raw.md": "---\ntitle: Raw\ndate: 2026-01-01\n---\nBody" } } })
    expect(await posts.get("raw", { ref: "draft" })).toMatchObject({ data: { title: "Raw", tags: [] }, body: "Body" })
  })

  it("deletes published documents only through publish()", async () => {
    const { content, posts, workspace } = await setup()
    const facade = openWorkspaceFiles(workspace as never, { mode: "write" })
    const saved = await posts.save("hello", hello)
    await content.publish({ expect: [{ collection: "posts", id: "hello", digest: saved.digest }] })
    const published = await facade.history.head({ ref: "published" })
    await expect(facade.history.commit({ ref: "published", ifHead: published!.id, changes: { delete: ["posts/hello.md"] } }))
      .rejects.toMatchObject({ code: "CONTENT_R0013", message: expect.stringContaining("only through content.publish()") })
    expect(await posts.get("hello")).toMatchObject({ id: "hello" })
    const draft = await facade.history.head({ ref: "draft" })
    await facade.history.commit({ ref: "draft", ifHead: draft!.id, changes: { delete: ["posts/hello.md"] } })
    expect(await posts.status("hello")).toMatchObject({ state: "deleted" })
    await expect(content.publish({ expect: [{ collection: "posts", id: "hello", digest: null }] })).resolves.toMatchObject({ documents: [{ id: "hello", change: "delete" }] })
    expect(await posts.get("hello")).toBeNull()
  })

  it("refuses directories and non-text writes at document paths", async () => {
    const { posts, workspace } = await setup()
    const facade = openWorkspaceFiles(workspace as never, { mode: "write" })
    await expect(facade.fs.mkdir("posts/folder.md" as never)).rejects.toMatchObject({ code: "CONTENT_INVALID", details: { id: "folder" } })
    await facade.fs.mkdir("posts/2026" as never, { recursive: true })
    const binary = new Uint8Array([0xff, 0xfe, 0x00, 0x80])
    await expect(facade.fs.writeFile("posts/blob.md" as never, binary)).rejects.toMatchObject({ code: "CONTENT_INVALID", message: expect.stringContaining("not UTF-8 text") })
    await expect(facade.history.commit({ ref: "draft", ifHead: null, changes: { put: { "posts/blob.md": binary } } }))
      .rejects.toMatchObject({ code: "CONTENT_INVALID", details: { id: "blob" } })
    const bytes = new TextEncoder().encode("---\ntitle: Bytes\ndate: 2026-01-01\n---\nBody")
    await facade.history.commit({ ref: "draft", ifHead: null, changes: { put: { "posts/bytes.md": bytes } } })
    expect(await posts.get("bytes", { ref: "draft" })).toMatchObject({ data: { title: "Bytes" } })
    const head = await facade.history.head({ ref: "draft" })
    await facade.history.commit({ ref: "draft", ifHead: head!.id, changes: { put: { "posts/wip.md": new TextEncoder().encode("---\ntitle: 3\n---\n") } } })
    expect(await posts.get("wip", { ref: "draft" })).toMatchObject({ issues: expect.any(Array) })
  })

  it("rejects stale and duplicate ifDigest values with WORKSPACE_CONFLICT", async () => {
    const { posts } = await setup()
    const first = await posts.save("hello", hello, { ifDigest: null })
    const duplicate = await rejection(posts.save("hello", hello, { ifDigest: null }))
    expect(isWorkspaceConflict(duplicate)).toBe(true)
    expect(duplicate.details).toMatchObject({ collection: "posts", id: "hello", ref: "draft", expected: null, actual: first.digest })
    const second = await posts.save("hello", { ...hello, body: "Edited" }, { ifDigest: first.digest })
    const stale = await rejection(posts.save("hello", { ...hello, body: "Lost" }, { ifDigest: first.digest }))
    expect(stale).toMatchObject({ code: "WORKSPACE_CONFLICT", details: { expected: first.digest, actual: second.digest } })
    await expect(posts.remove("hello", { ifDigest: first.digest })).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT" })
    expect((await posts.get("hello", { ref: "draft" }))?.body).toBe("Edited")
  })

  it("retries when another document moved the draft head", async () => {
    const { posts } = await setup()
    await posts.save("seed", hello)
    const saved = await Promise.all(["a", "b", "c", "d"].map(id => posts.save(id, { ...hello, data: { ...hello.data, title: id } }, { ifDigest: null })))
    expect(saved.map(document => document.data.title)).toEqual(["a", "b", "c", "d"])
    expect((await posts.status()).map(entry => entry.id)).toEqual(["a", "b", "c", "d", "seed"])
  })

  it("saves 50 different documents at the same time", async () => {
    const { posts } = await setup()
    const ids = Array.from({ length: 50 }, (_, index) => `post-${String(index).padStart(2, "0")}`)
    const results = await Promise.allSettled(ids.map(id => posts.save(id, { ...hello, data: { ...hello.data, title: id } })))
    expect(results.filter(result => result.status === "rejected")).toEqual([])
    expect((await posts.status()).map(entry => entry.id)).toEqual(ids)
  })

  it("starts an empty draft from published content on the first save", async () => {
    const { posts, workspace } = await setup()
    const facade = openWorkspaceFiles(workspace as never, { mode: "write" })
    await facade.history.commit({ ref: "published", ifHead: null, files: { "posts/old.md": "---\ntitle: Old\ndate: 2026-01-01\n---\n", "readme.md": "Site" } })
    expect(await posts.status("old")).toMatchObject({ state: "published" })
    await posts.save("new", hello)
    expect(await posts.status()).toEqual([expect.objectContaining({ id: "new", state: "draft" }), expect.objectContaining({ id: "old", state: "published" })])
    expect(await (await facade.history.open((await facade.history.head({ ref: "draft" }))!.id)).readFile("readme.md")).toBe("Site")
  })

  it("lets a draft seed hook save another document", async () => {
    const { posts, workspace } = await setup()
    const { history } = openWorkspaceFiles(workspace as never, { mode: "write" })
    await history.commit({ ref: "published", ifHead: null, files: { "posts/old.md": "---\ntitle: Old\ndate: 2026-01-01\n---\n" } })
    cleanup.push(registerWorkspacePlugin(workspace, {
      id: "save-after-seed",
      hooks: { "write:after": async ({ ref, path }) => {
        if (ref === "draft" && path === "posts/old.md") await posts.save("from-hook", hello)
      } },
    }))

    await posts.save("new", hello)
    expect((await posts.list({ ref: "draft" })).items.map(item => item.id)).toEqual(["from-hook", "new", "old"])
  }, 5_000)

  it("keeps the draft revision when the saved content is unchanged", async () => {
    const { posts } = await setup()
    const first = await posts.save("hello", hello)
    const again = await posts.save("hello", hello, { ifDigest: first.digest })
    expect(again.revision).toBe(first.revision)
  })

  it("publishes selected documents, deletions, and reports status", async () => {
    const { content, posts } = await setup()
    await posts.save("hello", hello)
    await posts.save("second", { ...hello, data: { ...hello.data, title: "Second" } })
    const first = await content.publish({ collection: "posts", ids: ["hello"], message: "Ship hello", metadata: { author: "maxi" } })
    expect(first.documents).toEqual([{ collection: "posts", id: "hello", change: "add" }])
    expect(first.revision).toMatchObject({ ref: "published", message: "Ship hello", metadata: { author: "maxi", content: { action: "publish" } } })
    expect(await posts.get("hello")).toMatchObject({ data: { title: "Hello" } })
    expect(await posts.get("second")).toBeNull()
    expect(await posts.status()).toEqual([
      expect.objectContaining({ id: "hello", state: "published" }),
      expect.objectContaining({ id: "second", state: "draft" }),
    ])

    await posts.save("hello", { ...hello, data: { ...hello.data, title: "Hello again" } })
    expect(await posts.status("hello")).toMatchObject({ state: "changed" })
    await posts.remove("second")
    expect(await posts.status("second")).toBeNull()

    await content.publish({ collection: "posts", ids: ["hello"] })
    await posts.remove("hello")
    expect(await posts.status("hello")).toMatchObject({ state: "deleted", draft: null })
    expect(await posts.get("hello")).toMatchObject({ data: { title: "Hello again" } })
    const deletion = await content.publish()
    expect(deletion.documents).toEqual([{ collection: "posts", id: "hello", change: "delete" }])
    expect(await posts.get("hello")).toBeNull()
    expect(await content.publish()).toEqual({ revision: null, documents: [] })
  })

  it("guards publish with ifHead and rejects unknown ids", async () => {
    const { content, posts } = await setup()
    await posts.save("hello", hello)
    await expect(content.publish({ ifHead: "0".repeat(64) })).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT", details: { ref: "published", actual: null } })
    const published = await content.publish({ ifHead: null })
    await posts.save("hello", { ...hello, body: "Next" })
    await expect(content.publish({ ifHead: null })).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT" })
    await content.publish({ ifHead: published.revision!.id })
    await expect(content.publish({ collection: "posts", ids: ["missing"] })).rejects.toMatchObject({ code: "CONTENT_NOT_FOUND" })
    await expect(content.publish({ ids: ["hello"] } as never)).rejects.toMatchObject({ code: "CONTENT_R0009" })
  })

  it("publishes exactly the reviewed drafts with expect", async () => {
    const { content, posts } = await setup()
    await posts.save("hello", hello)
    await posts.save("other", { ...hello, data: { ...hello.data, title: "Other" } })
    const reviewed = (await posts.status()).map(({ collection, id, draft }) => ({ collection, id, digest: draft }))
    const [helloDraft] = reviewed
    const result = await content.publish({ expect: [helloDraft!], message: "Approved hello" })
    expect(result.documents).toEqual([{ collection: "posts", id: "hello", change: "add" }])
    expect(await posts.status("other")).toMatchObject({ state: "draft" })

    const edited = await posts.save("other", { ...hello, data: { ...hello.data, title: "Edited after review" } })
    const conflict = await rejection(content.publish({ expect: reviewed }))
    expect(isWorkspaceConflict(conflict)).toBe(true)
    expect(conflict.details).toEqual({
      ref: "draft",
      documents: [{ collection: "posts", id: "other", expected: reviewed[1]!.digest, actual: edited.digest }],
    })
    expect(conflict.message).toContain("posts/other")
    expect(await posts.get("other")).toBeNull()

    expect(await content.publish({ expect: [helloDraft!, { collection: "posts", id: "other", digest: edited.digest }] })).toMatchObject({
      documents: [{ collection: "posts", id: "other", change: "add" }],
    })
    expect(await content.publish({ expect: [helloDraft!] })).toEqual({ revision: null, documents: [] })
  })

  it.each([false, true])("fences draft writes inside the publish transaction (unrelated: %s)", async (unrelated) => {
    let arm: (() => void) | undefined
    const workspace = await historyWorkspace((database, fresh) => {
      arm = () => {
        const batch = database.batch.bind(database)
        vi.spyOn(database, "batch").mockImplementationOnce(async (queries) => {
          const writer = fresh().history
          const head = await writer.head({ ref: "draft" })
          const path = unrelated ? "posts/other.md" : "posts/hello.md"
          await writer.commit({ ref: "draft", ifHead: head!.id, changes: { put: {
            [path]: { path, content: "---\ntitle: Concurrent\ndate: 2026-01-01\n---\nChanged" },
          } } })
          return await batch(queries)
        })
      }
    })
    const content = defineContent({ workspace, collections: { posts: documents({ path: "posts/*.md", fields }) }, logger: false })
    cleanup.push(() => content.dispose())
    const posts = content.collection("posts")
    const saved = await posts.save("hello", hello)
    arm!()
    const publishing = content.publish({ expect: [{ collection: "posts", id: "hello", digest: saved.digest }] })
    if (unrelated) {
      expect((await publishing).documents).toEqual([{ collection: "posts", id: "hello", change: "add" }])
      expect((await posts.get("hello"))?.digest).toBe(saved.digest)
      expect(await posts.get("other")).toBeNull()
    }
    else {
      await expect(publishing).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT", details: {
        ref: "draft", documents: [{ collection: "posts", id: "hello", expected: saved.digest, actual: expect.any(String) }],
      } })
      expect(await posts.get("hello")).toBeNull()
    }
  })

  it("publishes an expected deletion and rejects ambiguous expect options", async () => {
    const { content, posts } = await setup()
    const saved = await posts.save("hello", hello)
    await content.publish()
    await expect(content.publish({ expect: [{ collection: "posts", id: "hello", digest: null }] })).rejects.toMatchObject({
      code: "WORKSPACE_CONFLICT",
      details: { documents: [{ collection: "posts", id: "hello", expected: null, actual: saved.digest }] },
    })
    await posts.remove("hello")
    expect(await posts.status("hello")).toMatchObject({ state: "deleted", draft: null })
    expect((await content.publish({ expect: [{ collection: "posts", id: "hello", digest: null }] })).documents).toEqual([
      { collection: "posts", id: "hello", change: "delete" },
    ])
    expect(await posts.get("hello")).toBeNull()
    expect(await content.publish({ expect: [{ collection: "posts", id: "never", digest: null }] })).toEqual({ revision: null, documents: [] })

    const entry = { collection: "posts", id: "hello", digest: null }
    await expect(content.publish({ collection: "posts", expect: [entry] })).rejects.toMatchObject({ code: "CONTENT_R0009" })
    await expect(content.publish({ collection: "posts", ids: ["hello"], expect: [entry] })).rejects.toMatchObject({ code: "CONTENT_R0009" })
    await expect(content.publish({ expect: [] })).rejects.toMatchObject({ code: "CONTENT_R0009" })
    await expect(content.publish({ expect: [entry, entry] })).rejects.toMatchObject({ code: "CONTENT_R0009" })
    await expect(content.publish({ expect: [{ ...entry, digest: "" }] })).rejects.toMatchObject({ code: "CONTENT_R0009" })
    await expect(content.publish({ expect: [{ ...entry, collection: "pages" }] })).rejects.toMatchObject({ code: "CONTENT_COLLECTION_UNKNOWN" })
  })

  it("lists revisions per document, reads them, and restores one", async () => {
    const { content, posts } = await setup()
    const first = await posts.save("hello", hello, { metadata: { author: "ada" } })
    await posts.save("other", hello)
    const second = await posts.save("hello", { ...hello, body: "Second" })
    await content.publish()
    const history = await content.revisions("posts", "hello")
    expect(history.revisions.map(revision => revision.id)).toEqual([second.revision, first.revision])
    expect(history.revisions[1]).toMatchObject({ message: "Save posts/hello", metadata: { author: "ada", content: { action: "save" } } })
    expect((await content.revisions("posts", "hello", { limit: 1 })).cursor).toBe(second.revision)
    expect((await content.revisions("posts", "hello", { ref: "published" })).revisions).toHaveLength(1)
    expect((await posts.get("hello", { revision: first.revision }))?.body).toBe(hello.body)

    const restored = await posts.restore("hello", first.revision, { ifDigest: second.digest })
    expect(restored).toMatchObject({ body: hello.body, digest: first.digest })
    expect(await posts.status("hello")).toMatchObject({ state: "changed" })
    expect((await content.revisions("posts", "hello")).revisions[0]).toMatchObject({ id: restored.revision, metadata: { content: { action: "restore" } } })

    const recent = await content.revisions()
    expect(recent.revisions.map(revision => revision.id)).toEqual([restored.revision, second.revision, expect.any(String), first.revision])
    expect(recent.revisions[2]).toMatchObject({ metadata: { content: { action: "save", documents: [{ collection: "posts", id: "other" }] } } })
    expect((await content.revisions({ limit: 2 })).cursor).toBe(second.revision)
    expect((await content.revisions({ ref: "published" })).revisions).toEqual([expect.objectContaining({ metadata: expect.objectContaining({ content: expect.objectContaining({ action: "publish" }) }) })])
  })

  it("lists in the default sort of the collection until a call gives its own", async () => {
    const workspace = await historyWorkspace()
    const content = defineContent({ workspace, collections: { posts: documents({ path: "posts/**/*.md", fields, sort: { field: "date", direction: "desc" } }) }, logger: false })
    cleanup.push(() => content.dispose())
    const posts = content.collection("posts")
    await posts.save("a", { data: { title: "A", date: "2026-01-02" }, body: "" })
    await posts.save("b", { data: { title: "B", date: "2026-03-01" }, body: "" })
    await posts.save("c", { data: { title: "C", date: "2026-02-01" }, body: "" })
    await content.publish()

    expect((await posts.list()).items.map(item => item.id)).toEqual(["b", "c", "a"])
    expect((await posts.list({ sort: { field: "title" } })).items.map(item => item.id)).toEqual(["a", "b", "c"])
  })

  it("rejects a default sort that names an unknown field", () => {
    expect(() => documents({ path: "posts/**/*.md", fields, sort: { field: "missing" as "title" } })).toThrow(expect.objectContaining({ code: "CONTENT_DOCUMENTS_SORT_INVALID" }))
    expect(() => documents({ path: "posts/**/*.md", fields, sort: { field: "date", direction: "up" as "asc" } })).toThrow(expect.objectContaining({ code: "CONTENT_DOCUMENTS_SORT_INVALID" }))
  })

  it("lists with filters, search, sort, facets, totals, and cursors", async () => {
    const { content, posts } = await setup()
    await posts.save("vue-one", { data: { title: "Vue One", date: "2026-01-02", tags: ["vue"] }, body: "Signals" })
    await posts.save("vue-two", { data: { title: "Vue Two", date: "2026-03-01", tags: ["vue", "ssr"] }, body: "Hydration" })
    await posts.save("2026/react", { data: { title: "React", date: "2026-02-01", tags: ["react"] }, body: "Hooks" })
    expect((await posts.list()).total).toBe(0)
    await content.publish()

    const all = await posts.list({ sort: { field: "date", direction: "desc" }, facets: ["tags"] })
    expect(all.items.map(item => item.id)).toEqual(["vue-two", "2026/react", "vue-one"])
    expect(all.total).toBe(3)
    expect(all.facets?.tags).toEqual(expect.arrayContaining([{ value: "vue", count: 2 }, { value: "ssr", count: 1 }]))
    expect(all.items[0]).not.toHaveProperty("body")

    expect((await posts.list({ filter: { tags: "vue" } })).items.map(item => item.id)).toEqual(["vue-one", "vue-two"])
    expect((await posts.list({ filter: { date: new Date("2026-02-01") } })).items.map(item => item.id)).toEqual(["2026/react"])
    expect((await posts.list({ search: "hydration" })).items.map(item => item.id)).toEqual(["vue-two"])

    const page = await posts.list({ sort: { field: "title" }, limit: 2 })
    expect(page).toMatchObject({ total: 3, nextCursor: expect.any(String) })
    const rest = await posts.list({ sort: { field: "title" }, limit: 2, cursor: page.nextCursor! })
    expect(rest.items.map(item => item.id)).toEqual(["vue-two"])

    await posts.save("vue-one", { data: { title: "Vue One!", date: "2026-01-02" }, body: "Changed" })
    expect((await posts.list({ ref: "draft", filter: { id: "vue-one" } })).items[0]?.data.title).toBe("Vue One!")
    await content.publish()
    await expect(posts.list({ sort: { field: "title" }, limit: 2, cursor: page.nextCursor! })).rejects.toMatchObject({ reason: "stale" })
  })

  it("lists one revision and keeps its cursor valid after a publish (#6394)", async () => {
    const { content, posts } = await setup()
    expect(await posts.list()).toMatchObject({ items: [], revision: null })
    await posts.save("a", hello)
    const r1 = (await content.publish()).revision!.id
    await posts.save("b", hello)
    await posts.save("c", hello)
    await content.publish()

    const atR1 = await posts.list({ revision: r1 })
    expect(atR1).toMatchObject({ revision: r1, total: 1 })
    expect(atR1.items.map(item => [item.id, item.revision])).toEqual([["a", r1]])
    expect(await posts.list({ revision: r1, filter: { id: "none" } })).toMatchObject({ items: [], revision: r1 })

    const first = await posts.list({ limit: 1 })
    await posts.save("d", hello)
    await content.publish()
    await expect(posts.list({ limit: 1, cursor: first.nextCursor! })).rejects.toMatchObject({ reason: "stale" })
    const next = await posts.list({ limit: 1, cursor: first.nextCursor!, revision: first.revision! })
    expect(next.items.map(item => item.id)).toEqual(["b"])
    expect(next.revision).toBe(first.revision)

    await expect(posts.list({ ref: "published", revision: r1 })).rejects.toMatchObject({ code: "CONTENT_READ_REF_CONFLICT" })
  })

  it("reports when each document last changed on the ref it was read from", async () => {
    const { content, posts, workspace } = await setup()
    const first = await posts.save("first", hello)
    const second = await posts.save("second", hello)
    const { revision: published } = await content.publish({ collection: "posts", ids: ["first"] })
    const edited = await posts.save("first", { ...hello, body: "Edited" })
    const updatedAt = (page: { items: Array<{ id: string, updatedAt: string | null }> }) => Object.fromEntries(page.items.map(item => [item.id, item.updatedAt]))
    expect(updatedAt(await posts.list({ ref: "draft" }))).toEqual({ first: edited.updatedAt, second: second.updatedAt })
    const facade = openWorkspaceFiles(workspace as never, { mode: "write" })
    const head = await facade.history.head({ ref: "draft" })
    const foreign = await facade.history.commit({ ref: "draft", ifHead: head!.id, changes: { put: { "posts/third.md": "---\ntitle: Third\ndate: 2026-01-01\n---\n" } } })

    const draft = { first: edited.revision, second: second.revision, third: foreign.id }
    const createdAt = async (id: string) => (await (await facade.history.open(id)).revision).createdAt.toISOString()
    const expected = { first: await createdAt(draft.first), second: await createdAt(draft.second), third: foreign.createdAt.toISOString() }
    expect(edited.updatedAt).toBe(expected.first)
    expect(first.updatedAt).not.toBe(edited.updatedAt)
    expect(updatedAt(await posts.list({ ref: "draft" }))).toEqual(expected)
    expect(updatedAt(await posts.list())).toEqual({ first: published!.createdAt.toISOString() })
    expect((await posts.get("second", { ref: "draft" }))?.updatedAt).toBe(expected.second)

    const other = defineContent({ workspace, collections: { posts: documents({ path: "posts/**/*.md", fields }) }, logger: false })
    cleanup.push(() => other.dispose())
    expect(updatedAt(await other.collection("posts").list({ ref: "draft" }))).toEqual(expected)
  })

  it("serves only published documents from /api/content and refreshes Comark after publish", async () => {
    const { content, posts } = await setup()
    await posts.save("hello", hello)
    const read = async () => await content.handler(new Request("https://example.test/api/content/get/posts/hello"))
    expect(await (await read()).json()).toBeNull()
    await content.publish()
    const published = await read()
    expect(published.status).toBe(200)
    expect(await published.json()).toMatchObject({ path: "/posts/hello", data: { title: "Hello" } })

    await posts.save("hello", { ...hello, data: { ...hello.data, title: "Draft title" } })
    expect(await (await read()).json()).toMatchObject({ data: { title: "Hello" } })
    expect(await content.get("/posts/hello")).toMatchObject({ data: { title: "Hello" } })

    await content.publish()
    expect(await (await read()).json()).toMatchObject({ data: { title: "Draft title" } })
    expect(await content.list("posts")).toEqual([expect.objectContaining({ path: "/posts/hello" })])
  })

  it("is a read-only Collection over published documents", async () => {
    const { content, posts } = await setup()
    await posts.save("vue", { data: { title: "Vue", date: "2026-01-02", tags: ["vue"] }, body: "Body" })
    await posts.save("react", { data: { title: "React", date: "2026-01-03", tags: ["react"] } })
    await content.publish({ collection: "posts", ids: ["vue"] })
    await posts.save("draft-only", { data: { title: "Draft", date: "2026-01-04", tags: ["vue"] } })
    expect(() => defineCollectionHandler(posts)).toThrow(expect.objectContaining({ code: "SOURCE_COLLECTION_ACCESS_REQUIRED" }))
    const app = new H3().get("/posts", defineCollectionHandler({ ...posts, access: "public" }))
    const response = await app.request("/posts?tags=vue")
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      items: [{ collection: "posts", id: "vue", path: "posts/vue.md", data: { title: "Vue", date: "2026-01-02T00:00:00.000Z", tags: ["vue"] }, digest: expect.any(String), revision: expect.any(String), updatedAt: expect.any(String) }],
      nextCursor: null,
      total: 1,
    })
    expect((await app.request("/posts?secret=1")).status).toBe(400)
  })

  it("refreshes Comark when another runtime publishes", async () => {
    const { content, posts, workspace } = await setup()
    await posts.save("hello", hello)
    await content.publish()
    expect(await content.get("/posts/hello")).toMatchObject({ data: { title: "Hello" } })

    const other = defineContent({ workspace, collections: { posts: documents({ path: "posts/**/*.md", fields }) }, logger: false })
    cleanup.push(() => other.dispose())
    await other.collection("posts").save("hello", { ...hello, data: { ...hello.data, title: "From elsewhere" } })
    await other.publish()
    expect(await content.get("/posts/hello")).toMatchObject({ data: { title: "From elsewhere" } })
  })

  it("skips documents that stopped validating in list() and explains them in get()", async () => {
    const { content, posts, workspace } = await setup()
    await posts.save("hello", hello)
    await posts.save("untagged", { data: { title: "Untagged", date: "2026-01-01" } })
    await content.publish()
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const stricter = defineContent({
      workspace,
      collections: { posts: documents({ path: "posts/**/*.md", fields: { ...fields, tags: z.array(z.string()).min(1) } }) },
      logger: false,
    })
    cleanup.push(() => stricter.dispose())
    expect((await stricter.collection("posts").list()).items.map(item => item.id)).toEqual(["hello"])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("posts/untagged"))
    await expect(stricter.collection("posts").get("untagged")).rejects.toMatchObject({ code: "CONTENT_INVALID", details: { issues: [expect.objectContaining({ field: "tags" })] } })
  })

  it("refuses to publish a draft that no longer validates", async () => {
    const { posts, workspace } = await setup()
    await posts.save("untagged", { data: { title: "Untagged", date: "2026-01-01" } })
    const stricter = defineContent({
      workspace,
      collections: { posts: documents({ path: "posts/**/*.md", fields: { ...fields, tags: z.array(z.string()).min(1) } }) },
      logger: false,
    })
    cleanup.push(() => stricter.dispose())
    await expect(stricter.publish()).rejects.toMatchObject({ code: "CONTENT_INVALID", details: { id: "untagged", issues: [expect.objectContaining({ field: "tags" })] } })
    expect(await posts.status("untagged")).toMatchObject({ state: "draft", published: null })
  })

  it("reads the stored file with raw() even when it no longer validates", async () => {
    const { content, posts, workspace } = await setup()
    await posts.save("untagged", { data: { title: "Untagged", date: "2026-01-01" }, body: "Body" })
    await content.publish()
    const stricter = defineContent({
      workspace,
      collections: { posts: documents({ path: "posts/**/*.md", fields: { ...fields, tags: z.array(z.string()).min(1) } }) },
      logger: false,
    })
    cleanup.push(() => stricter.dispose())
    const strict = stricter.collection("posts")
    await expect(strict.get("untagged")).rejects.toMatchObject({ code: "CONTENT_INVALID" })
    const raw = await strict.raw("untagged")
    expect(raw).toEqual({
      collection: "posts",
      id: "untagged",
      path: "posts/untagged.md",
      text: "---\ntitle: Untagged\ndate: 2026-01-01\n---\n\nBody",
      digest: (await posts.status("untagged"))!.published,
      revision: expect.any(String),
    })
    expect(await strict.raw("untagged", { ref: "draft" })).toEqual({ ...raw, revision: expect.any(String) })
    expect(await strict.raw("untagged", { revision: raw!.revision })).toEqual(raw)
    expect(await strict.raw("missing")).toBeNull()
    await expect(strict.raw("untagged", { ref: "draft", revision: raw!.revision })).rejects.toMatchObject({ code: "CONTENT_READ_REF_CONFLICT" })
  })

  it("pins the Comark Source to the draft ref with withRef()", async () => {
    const { content, posts } = await setup()
    await posts.save("hello", hello)
    const source = content.getSource("posts")!
    expect(await source.keys()).toEqual([])
    const draft = source.withRef!("draft")
    expect(await draft.keys()).toEqual(["posts/hello.md"])
    expect(await draft.getItem("posts/hello.md")).toContain("title: Hello")
    expect(() => source.withRef!("main")).toThrow(expect.objectContaining({ code: "CONTENT_REF_INVALID" }))
  })

  it("exposes the field JSON Schema and gives Comark its subset", async () => {
    const { content, posts } = await setup()
    expect(posts.schema).toEqual({
      type: "object",
      properties: {
        title: { type: "string", minLength: 1 },
        date: { type: "string", format: "date-time" },
        tags: { type: "array", items: { type: "string" }, default: [] },
        summary: { type: "string" },
      },
      required: ["title", "date"],
    })
    expect(content.getSource("posts")?.schema).toEqual({
      type: "object",
      properties: { title: { type: "string" }, date: { type: "string" }, tags: { type: "array", items: { type: "string" } }, summary: { type: "string" } },
      required: ["title", "date"],
    })
  })

  it("projects plain Valibot fields without a wrapper and warns once per untyped field", async () => {
    const workspace = await historyWorkspace()
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const define = () => defineContent({
      workspace,
      collections: {
        events: documents({
          path: "events/*.md",
          fields: {
            title: v.pipe(v.string(), v.minLength(1)),
            day: v.optional(v.pipe(v.string(), v.isoDate())),
            venue: optional(v.string()),
            ends: optional(z.coerce.date()),
            seats: v.pipeAsync(v.number(), v.checkAsync(async seats => seats > 0)),
            extra: z.unknown(),
          },
        }),
      },
      logger: false,
    })
    const content = define()
    cleanup.push(() => content.dispose())
    const events = content.collection("events")
    expect(events.schema).toEqual({
      type: "object",
      properties: {
        title: { type: "string", minLength: 1 },
        day: { type: "string", format: "date" },
        venue: { type: "string" },
        ends: { type: "string", format: "date-time" },
        seats: {},
        extra: {},
      },
      required: ["title", "seats"],
    })
    const saved = await events.save("launch", { data: { title: "Launch", day: "2026-10-14", venue: "Online", seats: 3 } })
    expect(saved.data).toEqual({ title: "Launch", day: "2026-10-14", venue: "Online", seats: 3 })
    expect((await events.save("empty", { data: { title: "", seats: 0 } })).issues?.map(issue => issue.field)).toEqual(["title", "seats"])
    const warnings = () => warn.mock.calls.map(([message]) => String(message)).filter(message => message.includes("\"events\""))
    expect(warnings()).toEqual([
      expect.stringContaining("field \"seats\" has no JSON Schema"),
      expect.stringContaining("field \"extra\" has no JSON Schema"),
    ])
    expect(warnings()[1]).toContain("https://vitehub.dev/docs/content/configure#json-schema")
    const again = define()
    cleanup.push(() => again.dispose())
    expect(warnings()).toHaveLength(2)
  })

  it("covers every field helper with one import", () => {
    expect(image).toBe(blobImage)
    expect(file).toBe(blobFile)
    const fields = documents({ path: "posts/*.md", fields: { cover: optional(image()), attachment: optional(file({ accept: "application/pdf" })), seo: seo({ image: image() }) } }).fields
    expect(Object.keys(fields)).toEqual(["cover", "attachment", "seo"])
  })

  it("treats optional() fields as absent and accepts Standard Schemas from different libraries", async () => {
    const { posts } = await setup()
    const saved = await posts.save("plain", { data: { title: "Plain", date: "2026-01-01" } })
    expect(saved.data).toEqual({ title: "Plain", date: new Date("2026-01-01"), tags: [] })
    const summary = await posts.save("summary", { data: { title: "Sum", date: "2026-01-01", summary: "Short" } })
    expect(summary.data.summary).toBe("Short")
    // @ts-expect-error summary must be a string
    await expect(posts.save("bad", { data: { title: "Bad", date: "2026-01-01", summary: 4 } })).resolves.toMatchObject({ issues: [expect.objectContaining({ field: "summary" })] })
  })

  it("rejects ids outside the collection", async () => {
    const { posts } = await setup()
    for (const id of ["", "../secret", "/abs", "a//b", "trailing/"]) {
      await expect(posts.save(id, hello)).rejects.toMatchObject({ code: "CONTENT_DOCUMENT_ID_INVALID" })
    }
  })

  it("fails clearly without retained history", async () => {
    registerWorkspace("memory-content", { store: { driver: "memory" } })
    const content = defineContent({ workspace: "memory-content", collections: { posts: documents({ path: "posts/*.md", fields }) } })
    cleanup.push(() => content.dispose())
    await expect(content.collection("posts").save("hello", hello)).rejects.toMatchObject({ code: "CONTENT_R0007" })
  })

  it("evaluates authorize through can() and denies without a policy", async () => {
    const { content } = await setup()
    expect(await content.can({ user: { role: "editor" }, collection: "posts", action: "write" })).toBe(false)
    const policy = vi.fn(({ user, action }: { user: Record<string, unknown> | null | undefined, action: string }) => user?.role === "editor" && action !== "publish")
    const { content: guarded } = await setup({ authorize: policy })
    expect(await guarded.can({ user: { role: "editor" }, collection: "posts", action: "write", id: "hello" })).toBe(true)
    expect(await guarded.can({ user: { role: "editor" }, collection: "posts", action: "publish" })).toBe(false)
    expect(await guarded.can({ user: null, collection: "posts", action: "read-draft" })).toBe(false)
    expect(policy).toHaveBeenCalledWith({ user: { role: "editor" }, collection: "posts", action: "write", id: "hello", tenant: null })
    // @ts-expect-error unknown collection
    await expect(guarded.can({ user: null, collection: "pages", action: "read-draft" })).rejects.toMatchObject({ code: "CONTENT_COLLECTION_UNKNOWN" })
  })

  it("passes the Auth user and the Agent Actor to authorize", async () => {
    const policy = vi.fn<ContentAuthorize>(({ user, actor, action }) => user?.role === "editor" || (action === "read-draft" && actor?.kind === "agent"))
    const { content } = await setup({ authorize: policy })
    const actor = { id: "agent:writer", kind: "agent", meta: { authUserId: "u1" } }
    expect(await content.can({ actor, collection: "posts", action: "read-draft" })).toBe(true)
    expect(policy).toHaveBeenLastCalledWith({ user: null, actor, collection: "posts", action: "read-draft", tenant: null })
    expect(await content.can({ user: { role: "editor" }, actor, collection: "posts", action: "publish", id: "hello" })).toBe(true)
    expect(policy).toHaveBeenLastCalledWith({ user: { role: "editor" }, actor, collection: "posts", action: "publish", id: "hello", tenant: null })
    expect(await content.can({ actor, collection: "posts", action: "write" })).toBe(false)
    await expect(content.can({ actor: { kind: "agent" } as never, collection: "posts", action: "read-draft" })).rejects.toMatchObject({ code: "CONTENT_CAN_INPUT_INVALID" })
    await expect(content.can({ user: "editor" as never, collection: "posts", action: "read-draft" })).rejects.toMatchObject({ code: "CONTENT_CAN_INPUT_INVALID" })
  })

  it("keeps read-only sources next to collections and rejects bad definitions", async () => {
    const workspace = await historyWorkspace()
    const docs = { keys: () => ["index.md"], getItem: () => "# Docs", getItemRaw: () => "# Docs" }
    const content = defineContent({ workspace, sources: { docs }, collections: { posts: documents({ path: "posts/*.md", fields }) }, logger: false })
    cleanup.push(() => content.dispose())
    expect(await content.list("docs")).toEqual([expect.objectContaining({ path: "/" })])
    expect(content.getSource("posts")).toBeDefined()
    const [posts, ...rest] = content.collections()
    expect(rest).toEqual([])
    expect(posts).toBe(content.collection("posts"))
    expect(posts).toMatchObject({ name: "posts", path: "posts/*.md", fields: ["title", "date", "tags", "summary"], schema: { type: "object" } })
    const sourcesOnly = defineContent({ sources: { docs }, logger: false })
    cleanup.push(() => sourcesOnly.dispose())
    expect(sourcesOnly.collections()).toEqual([])

    const defaultStore = defineContent({ collections: { posts: documents({ path: "posts/*.md", fields }) }, logger: false })
    cleanup.push(() => defaultStore.dispose())
    await expect(defaultStore.collection("posts").list()).rejects.toMatchObject({ code: "CONTENT_COLLECTIONS_WORKSPACE_MISSING", message: expect.stringContaining("Install it") })
    expect(() => defineContent({ workspace, sources: { posts: docs }, collections: { posts: documents({ path: "posts/*.md", fields }) } })).toThrow("same name")
    const overlapping = (left: ReturnType<typeof documents> | ReturnType<typeof singleton>, right: ReturnType<typeof documents> | ReturnType<typeof singleton>) => () => defineContent({ workspace, collections: { left, right }, logger: false })
    expect(overlapping(documents({ path: "posts/*.md", fields }), documents({ path: "posts/**/*.md", fields }))).toThrow("overlap")
    expect(overlapping(documents({ path: "**/*.md", fields }), documents({ path: "posts/a*.md", fields }))).toThrow("overlap")
    expect(overlapping(documents({ path: "posts/a?/*.md", fields }), documents({ path: "posts/*b/*.md", fields }))).toThrow("overlap")
    expect(overlapping(documents({ path: "pages/**/*.md", fields }), singleton({ path: "pages/home.md", fields }))).toThrow("overlap")
    expect(overlapping(singleton({ path: "settings.json", fields }), singleton({ path: "./settings.json", fields }))).toThrow("overlap")
    for (const [left, right] of [
      [documents({ path: "posts/*.md", fields }), documents({ path: "posts/*/*.md", fields })],
      [documents({ path: "posts/**/*.md", fields }), documents({ path: "notes/**/*.md", fields })],
      [documents({ path: "posts/*.md", fields }), documents({ path: "posts/*.json", fields })],
      [documents({ path: "data/*.json", fields }), singleton({ path: "settings.json", fields })],
    ] as const) {
      const separate = defineContent({ workspace, collections: { left, right }, logger: false })
      await separate.dispose()
    }
    expect(() => documents({ path: "posts/**", fields })).toThrow("must end with one extension")
    expect(() => documents({ path: "posts/{a,b}/*.md", fields })).toThrow("only *, **, and ?")
    expect(() => documents({ path: "posts/*.md", fields: { title: "string" as never } })).toThrow("Standard Schema")
    expect(() => documents({ path: "posts/*.md", fields, components: { note: { content: { title: { from: "heading", index: -1 } } } } })).toThrow("note.content.title.index")
    expect(() => documents({ path: "posts/*.md", fields, components: { note: { props: { tone: { type: "string", options: [1 as never] } } } } })).toThrow("note.props.tone.options.0")
    expect(() => documents({ path: "posts/*.md", fields, components: { Alert: {} } })).toThrow("lowercase Comark tag")
    expect(() => documents({ path: "posts/*.md", fields, components: { alert: { kind: "section" as never } } })).toThrow("'block' or 'inline'")
    expect(() => documents({ path: "posts/*.md", fields, components: { alert: { props: { type: { type: "enum" as never } } } } })).toThrow("string, number, boolean, json, image, or file")
    expect(() => documents({ path: "posts/*.md", fields, components: { note: { props: { icon: { type: "image", store: "" } } } } })).toThrow("must be a Blob Store name")
    expect(() => documents({ path: "posts/*.md", fields, components: { note: { props: { icon: { type: "image", default: 1 as never } } } } })).toThrow("default must be a string")
    expect(() => documents({ path: "posts/*.md", fields, components: { note: { props: { title: { type: "string", store: "media" } as never } } } })).toThrow("store needs type 'image' or 'file'")
  })

  it("reads a ** inside a file or folder name as *, like the Workspace glob and the overlap check", async () => {
    const workspace = await historyWorkspace()
    const content = defineContent({
      workspace,
      collections: {
        top: documents({ path: "posts/**.md", fields }),
        drafts: documents({ path: "posts/drafts/*.md", fields }),
        archive: documents({ path: "archive/a**/*.md", fields }),
      },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    await content.collection("top").save("hello", hello)
    await content.collection("drafts").save("idea", hello)
    await content.collection("archive").save("a2026/old", hello)
    const facade = openWorkspaceFiles(workspace, { mode: "write" })
    const head = await facade.history.head({ ref: "draft" })
    await facade.history.commit({ ref: "draft", ifHead: head!.id, changes: { put: { "archive/a.md": "---\ntitle: Root\ndate: 2026-10-14\n---\n" } } })
    expect((await content.collection("top").list({ ref: "draft" })).items.map(item => item.id)).toEqual(["hello"])
    expect((await content.collection("drafts").list({ ref: "draft" })).items.map(item => item.id)).toEqual(["idea"])
    expect((await content.collection("archive").list({ ref: "draft" })).items.map(item => item.id)).toEqual(["a2026/old"])
    await expect(content.collection("top").get("drafts/idea", { ref: "draft" })).rejects.toMatchObject({ code: "CONTENT_DOCUMENT_OUTSIDE_COLLECTION" })
  })

  it("declares the Comark components that bodies may use", async () => {
    const workspace = await historyWorkspace()
    const content = defineContent({
      workspace,
      collections: {
        posts: documents({ path: "posts/*.md", fields, components: { alert: { props: { type: { type: "string", default: "info" } } }, badge: { kind: "inline", label: "Badge" } } }),
        notes: documents({ path: "notes/*.md", fields }),
      },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    expect(content.collection("posts").components).toEqual({
      alert: { kind: "block", props: { type: { type: "string", default: "info" } } },
      badge: { kind: "inline", label: "Badge" },
    })
    expect(content.collection("notes").components).toEqual({})
  })

  it("declares the Comark components of a singleton page", async () => {
    const workspace = await historyWorkspace()
    const content = defineContent({
      workspace,
      collections: {
        home: singleton({ path: "pages/home.md", fields: { title: z.string() }, components: { hero: { label: "Hero", props: { typing: { type: "boolean" } } } } }),
        settings: singleton({ path: "settings.json", fields: { name: z.string() } }),
      },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    expect(content.collection("home").components).toEqual({ hero: { kind: "block", label: "Hero", props: { typing: { type: "boolean" } } } })
    expect(content.collection("settings").components).toEqual({})
    expect(() => singleton({ path: "pages/home.md", fields: { title: z.string() }, components: [] as never })).toThrow("singleton(\"pages/home.md\") components must be a record")
  })

  it("declares image and file props that keep a picked Media file as a string attribute", async () => {
    const workspace = await historyWorkspace()
    const content = defineContent({
      workspace,
      collections: {
        posts: documents({
          path: "posts/*.md",
          fields,
          components: { "field-note": { props: { title: { type: "string" }, icon: { type: "image", store: "media" }, guide: { type: "file", default: "guides/train.pdf" } } } },
        }),
      },
      logger: false,
    })
    cleanup.push(() => content.dispose())
    expect(content.collection("posts").components).toEqual({
      "field-note": { kind: "block", props: { title: { type: "string" }, icon: { type: "image", store: "media" }, guide: { type: "file", default: "guides/train.pdf" } } },
    })
    const body = "::field-note{title=\"Book about 90 days ahead\" icon=\"/media/icons/train.webp\" guide=\"guides/train.pdf\"}\nBook early.\n::\n"
    await content.collection("posts").save("trains", { data: { title: "Trains", date: "2026-11-01" }, body })
    expect((await content.collection("posts").get("trains", { ref: "draft" }))?.body).toBe(body)
  })

  it("types data from field outputs and save input from field inputs", async () => {
    const { content, posts } = await setup()
    const document = await posts.get("hello")
    expectTypeOf(document).toEqualTypeOf<ContentDocument<{ title: string, date: Date, tags: string[], summary?: string | undefined }> | null>()
    expectTypeOf(posts.save).parameter(1).toHaveProperty("data").toEqualTypeOf<{ title: string, date?: unknown, tags?: string[] | undefined, summary?: string | undefined }>()
    // @ts-expect-error only defined collections can be opened
    expect(() => content.collection("pages")).toThrow(expect.objectContaining({ code: "CONTENT_COLLECTION_UNKNOWN" }))
    expectTypeOf<StandardSchemaV1.InferOutput<ReturnType<typeof optional<typeof fields.title>>>>().toEqualTypeOf<string | undefined>()
  })
})
