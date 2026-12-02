import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createClient } from "@libsql/client"
import { readViteHubConsoleActionFailure } from "@vite-hub/internal/console"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { registerWorkspacePlugin, useWorkspace } from "@vite-hub/workspace"
import { registerWorkspace } from "@vite-hub/workspace/test"

import { createFakeGitHub, textSha } from "../../workspace/test/fake-github.ts"
import { contentSessionsSchema } from "../src/database.ts"
import { documents } from "../src/collections.ts"
import { defineContent, defineContentHandler } from "../src/index.ts"
import { defineContentPreset } from "../src/presets.ts"
import { createContentConsoleActions } from "../src/runtime/console.ts"

import type { FakeGitHub } from "../../workspace/test/fake-github.ts"
import type { ContentDocumentUrl } from "../src/index.ts"

const sessionsTable = await readFile(new URL("./fixtures/sessions.sql", import.meta.url), "utf8")
const cleanup: Array<() => Promise<void> | void> = []
let fake: FakeGitHub
let workspaces = 0

// A preset that publishes with pull requests, as the GitHub store of `@vite-hub/cms` does with `publish: "pr"`.
const pullRequests = defineContentPreset({
  name: "pull-requests",
  options: { workspace: "content" },
  configure: options => ({ workspace: options.workspace, publish: "pr" }),
})

const page = (title: string, body = "Body\n") => `---\ntitle: ${title}\n---\n${body}`

beforeEach(() => {
  fake = createFakeGitHub()
  vi.stubGlobal("fetch", vi.fn(fake.fetch))
  vi.stubEnv("VITEHUB_GITHUB_TOKEN", "")
  vi.stubEnv("FORGES_GITHUB_TOKEN", "")
})

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

async function setup(options: { authorize?: () => boolean, database?: boolean, files?: Record<string, string>, path?: string[], publish?: "commit" | "pr", root?: string, url?: ContentDocumentUrl<{ title: string }>, seed?: boolean, token?: string | undefined } = {}) {
  if (options.seed !== false) fake.commit("main", options.files ?? {
    "README.md": "# Docs\n",
    "package.json": "{}\n",
    "content/posts/a.md": page("A"),
  })
  let database: ReturnType<typeof drizzle> | undefined
  if (options.database !== false) {
    const root = await mkdtemp(join(tmpdir(), "vitehub-content-github-"))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const client = createClient({ url: `file:${join(root, "sessions.sqlite")}` })
    cleanup.push(() => client.close())
    database = drizzle({ client: client })
    for (const statement of sessionsTable.split(";").filter(statement => statement.trim())) await database.run(sql.raw(statement))
  }
  const workspace = `github-${process.pid}-${++workspaces}`
  registerWorkspace(workspace, {
    store: {
      driver: "github",
      repo: "onmax/repo",
      ...("token" in options ? (options.token === undefined ? {} : { token: options.token }) : { token: "token" }),
      branch: "main",
      root: options.root ?? "",
      refs: { published: "main", draft: "vitehub/content" },
      ...(database ? { database } : {}),
    },
    rules: { "**": { write: false } },
  })
  const content = defineContent({
    ...(options.publish === "pr" ? { extends: [pullRequests, { workspace }] as const } : { workspace }),
    collections: { posts: documents({ path: options.path ?? ["content/posts/**/*.md"], fields: { title: z.string() }, ...(options.url ? { url: options.url } : {}) }) },
    logger: false,
    ...(options.authorize ? { authorize: options.authorize } : {}),
  })
  cleanup.push(() => content.dispose())
  return { content, posts: content.collection("posts"), workspace }
}

describe("Content on the GitHub store", () => {
  it("fails a request with a coded error that names the missing token", async () => {
    const { content, posts } = await setup({ token: undefined, url: "/posts/:id" })
    const named = { code: "WORKSPACE_R0072", message: expect.stringContaining("VITEHUB_GITHUB_TOKEN") }
    await expect(content.resolve("/posts/a", { ref: "draft" })).rejects.toMatchObject(named)
    await expect(posts.get("a")).rejects.toMatchObject(named)
  })

  it("answers /api/content with the code and fix of the missing token", async () => {
    const { content } = await setup({ token: undefined })
    const response = await defineContentHandler(content).fetch(new Request(`https://example.com/api/content/get/posts/a`))
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      error: "internal_error",
      code: "WORKSPACE_R0072",
      message: expect.stringContaining("VITEHUB_GITHUB_TOKEN"),
      fix: expect.stringContaining("VITEHUB_GITHUB_TOKEN"),
      docs: expect.stringMatching(/workspace_r0072$/),
    })
  })

  it("reads published documents from the main branch", async () => {
    const { posts } = await setup()
    expect(await posts.get("a")).toMatchObject({ data: { title: "A" }, body: "Body\n" })
    expect((await posts.list()).items.map(item => item.id)).toEqual(["a"])
    expect(await posts.status("a")).toMatchObject({ state: "published" })
  })

  it("reads documents and sitemap dates when GitHub file history times out", async () => {
    const { content, posts } = await setup({ url: "/posts/:id" })
    const date = "2026-10-20T08:00:00.000Z"
    fake.commit("main", { "content/posts/a.md": page("Edited") }, { author: { date, name: "Ada" } })
    fake.commit("main", { "README.md": "# Edited readme\n" })
    fake.respond(request => request.operation === "FileHistory" ? new Response("Gateway Timeout", { status: 504 }) : undefined)

    expect(await posts.get("a")).toMatchObject({ updatedAt: date })
    expect((await posts.list()).items).toMatchObject([{ id: "a", updatedAt: date }])
    expect(await content.sitemap()).toMatchObject([{ id: "a", lastmod: date }])
    expect(fake.requests.some(request => request.operation === "FileHistory")).toBe(true)
  })

  it("uses the published merge date, not the draft edit returned by GitHub file history", async () => {
    const { content, posts } = await setup({ url: "/posts/:id" })
    const published = fake.branch("vitehub/content", "main")
    const editedAt = "2026-10-14T08:00:00.000Z"
    const edited = fake.commit("vitehub/content", { "content/posts/a.md": page("Edited") }, { author: { date: editedAt, name: "Ada" } })
    fake.openPull("vitehub/content", "main", "Publish A")
    fake.mergePullRequest(1)
    const merged = fake.head("main")!
    const mergedAt = new Date(fake.commits.get(merged)!.author!.date!).toISOString()
    const head = fake.commit("main", { "README.md": "# After publication\n" })
    fake.respond(request => request.operation === "FileHistory" ? Response.json({ data: { repository: { object: {
      ...(String(request.body?.query).includes("recent:") ? { recent: { nodes: [
        { oid: head, parents: { nodes: [{ oid: merged }] } },
        { oid: merged, parents: { nodes: [{ oid: published }, { oid: edited }] } },
      ] } } : {}),
      p0: { nodes: [{ oid: edited, authoredDate: editedAt }] },
    } } } }) : undefined)

    expect(await posts.get("a")).toMatchObject({ updatedAt: mergedAt })
    expect(await content.sitemap()).toMatchObject([{ id: "a", lastmod: mergedAt }])
  })

  it("creates the draft branch with the first save, without a seed commit", async () => {
    const { posts } = await setup()
    const main = fake.head("main")
    const saved = await posts.save("b", { data: { title: "B" }, body: "New\n" })
    const draft = fake.head("vitehub/content")!
    expect(draft).toBe(saved.revision)
    expect(fake.commits.get(draft)!.parents).toEqual([main])
    expect(fake.commits.get(draft)!.message.split("\n")[0]).toBe("Save posts/b")
    expect(fake.tree("vitehub/content").map(entry => entry.path).sort()).toEqual(["README.md", "content/posts/a.md", "content/posts/b.md", "package.json"])
    expect(fake.head("main")).toBe(main)
    expect(await posts.status("b")).toMatchObject({ state: "draft" })
    expect(await posts.status("a")).toMatchObject({ state: "published" })
    expect((await posts.list({ ref: "draft" })).items.map(item => item.id)).toEqual(["a", "b"])
  })

  it("lets a draft sync hook save another document", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const { posts, workspace } = await setup()
    await posts.save("b", { data: { title: "B" }, body: "Draft\n" })
    fake.commit("main", { "content/posts/a.md": page("Updated A") })
    vi.advanceTimersByTime(6_000)
    cleanup.push(registerWorkspacePlugin(workspace, {
      id: "save-after-sync",
      hooks: { "write:after": async ({ ref, path }) => {
        if (ref === "draft" && path === "content/posts/a.md") await posts.save("from-hook", { data: { title: "From hook" }, body: "Draft\n" })
      } },
    }))

    await posts.save("c", { data: { title: "C" }, body: "Draft\n" })
    expect((await posts.list({ ref: "draft" })).items.map(item => item.data.title)).toEqual(["Updated A", "B", "C", "From hook"])
  })

  it("compares digests as Git blob shas", async () => {
    const { posts } = await setup()
    const saved = await posts.save("b", { data: { title: "B" }, body: "New\n" }, { ifDigest: null })
    const raw = (await posts.raw("b", { ref: "draft" }))!
    expect(saved.digest).toBe(textSha(raw.text))
    expect(saved.digest).toBe(fake.tree("vitehub/content").find(entry => entry.path === "content/posts/b.md")!.sha)
    expect(raw.digest).toBe(saved.digest)
    await expect(posts.save("b", { data: { title: "B2" }, body: "" }, { ifDigest: textSha("old") })).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT", status: 409 })
    const again = await posts.save("b", { data: { title: "B2" }, body: "" }, { ifDigest: saved.digest })
    expect(again.digest).toBe(textSha((await posts.raw("b", { ref: "draft" }))!.text))
    // The same content keeps the draft revision.
    const head = fake.head("vitehub/content")
    await posts.save("b", { data: { title: "B2" }, body: "" })
    expect(fake.head("vitehub/content")).toBe(head)
  })

  it("keeps the content metadata of a save in the commit and reads it back", async () => {
    const { posts, content } = await setup()
    await posts.save("b", { data: { title: "B" }, body: "" })
    const { revisions } = await content.revisions("posts", "b")
    expect(revisions[0]).toMatchObject({ ref: "draft", message: "Save posts/b", metadata: { content: { action: "save", documents: [{ collection: "posts", id: "b" }] } } })
  })

  it("deletes a published document from a draft that does not exist yet", async () => {
    const { posts } = await setup()
    await posts.remove("a")
    expect(fake.tree("vitehub/content").map(entry => entry.path).sort()).toEqual(["README.md", "package.json"])
    expect(await posts.get("a", { ref: "published" })).toMatchObject({ id: "a" })
  })

  it("publishes the draft to the main branch and leaves the other files alone", async () => {
    const { posts, content } = await setup()
    await posts.save("b", { data: { title: "B" }, body: "New\n" })
    const result = await content.publish()
    expect(result.documents).toEqual([{ collection: "posts", id: "b", change: "add" }])
    expect(fake.head("main")).toBe(result.revision!.id)
    expect(fake.tree("main").map(entry => entry.path).sort()).toEqual(["README.md", "content/posts/a.md", "content/posts/b.md", "package.json"])
    expect(await posts.get("b")).toMatchObject({ data: { title: "B" } })
    expect(await posts.status("b")).toMatchObject({ state: "published" })
  })

  it("denies writes outside the collections at the repository root", async () => {
    const { workspace, posts } = await setup()
    await posts.save("b", { data: { title: "B" }, body: "" })
    const history = useWorkspace(workspace as never, { mode: "write" }).history
    const head = (await history.head({ ref: "draft" }))!.id
    await expect(history.commit({ ref: "draft", ifHead: head, changes: { put: { "package.json": { content: "{\"name\":\"x\"}" } } } }))
      .rejects.toThrow("does not allow writeFile for package.json")
    await expect(history.commit({ ref: "draft", ifHead: head, changes: { put: { "content/notes.md": { content: "x" } } } }))
      .rejects.toThrow("does not allow writeFile for content/notes.md")
    await expect(history.commit({ ref: "draft", ifHead: head, changes: { delete: ["README.md"] } }))
      .rejects.toThrow("does not allow rm for README.md")
    expect(fake.head("vitehub/content")).toBe(head)
  })

  it("keeps sessions in the Database that the store carries", async () => {
    const { content } = await setup()
    const session = "session-one"
    const result = await content.sessions.acquire("posts", "a", { session, user: { id: "user-1", name: "Ada" } })
    expect(result).toMatchObject({ editing: true, sessions: [{ session, user: { id: "user-1" } }] })
  })

  it("explains a missing Database for sessions", async () => {
    const { content } = await setup({ database: false })
    await expect(content.sessions.list("posts")).rejects.toThrow("uses the \"github\" Store, which has none")
  })

  it("refuses to schedule a publish", async () => {
    const { posts, content } = await setup()
    const saved = await posts.save("b", { data: { title: "B" }, body: "" })
    await expect(content.schedule({ at: new Date(Date.now() + 60_000), expect: [{ collection: "posts", id: "b", digest: saved.digest }] }))
      .rejects.toMatchObject({ code: "CONTENT_R0016", message: expect.stringContaining("needs the Blob + Database store") })
  })

  it("reports scheduling as unavailable to the Console without calling GitHub", async () => {
    const { content } = await setup()
    const actions = createContentConsoleActions({ default: content })

    expect((await actions.setup!({ user: null })).schedule).toEqual({
      message: "The GitHub store does not support scheduled publishing. Publish documents with Publish instead.",
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it("keeps working in a folder of the repository", async () => {
    fake.commit("main", { "site/content/posts/a.md": page("A") })
    const { posts } = await setup({ root: "site" })
    // The collection path is relative to the folder.
    expect((await posts.list()).items.map(item => item.id)).toEqual(["a"])
    await posts.save("c", { data: { title: "C" }, body: "" })
    expect(fake.tree("vitehub/content").map(entry => entry.path)).toContain("site/content/posts/c.md")
  })

  describe("with changes made directly on the published branch", () => {
    /** A commit by someone else on `main`. The Store keeps a branch head for 5 seconds, so time passes too. */
    function onMain(changes: Record<string, string>) {
      fake.commit("main", changes)
      vi.advanceTimersByTime(6_000)
    }

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] })
    })

    it("publishes only what the draft changed and leaves edits made on main alone", async () => {
      const { posts, content } = await setup()
      await posts.save("b", { data: { title: "B" }, body: "New\n" })
      onMain({ "content/posts/a.md": page("A2"), "content/posts/c.md": page("C") })
      expect(await posts.status("a")).toMatchObject({ state: "published" })
      expect(await posts.status("c")).toMatchObject({ state: "published" })
      expect(await posts.status("b")).toMatchObject({ state: "draft" })
      const result = await content.publish()
      expect(result.documents).toEqual([{ collection: "posts", id: "b", change: "add" }])
      const tree = new Map(fake.tree("main").map(entry => [entry.path, entry.sha]))
      expect(tree.get("content/posts/a.md")).toBe(textSha(page("A2")))
      expect(tree.get("content/posts/c.md")).toBe(textSha(page("C")))
      expect(tree.has("content/posts/b.md")).toBe(true)
      expect(fake.head("main")).toBe(result.revision!.id)
    })

    it("refuses the whole publish when a document changed on both branches", async () => {
      const { posts, content } = await setup()
      const a = (await posts.raw("a"))!
      await posts.save("a", { data: { title: "A draft" }, body: "" }, { ifDigest: a.digest })
      await posts.save("b", { data: { title: "B" }, body: "" })
      onMain({ "content/posts/a.md": page("A main") })
      const main = fake.head("main")
      await expect(content.publish()).rejects.toMatchObject({
        code: "WORKSPACE_CONFLICT",
        message: expect.stringContaining("ifPublishedDigest"),
        details: { ref: "published", documents: [{ collection: "posts", id: "a", expected: a.digest, actual: textSha(page("A main")) }] },
      })
      expect(fake.head("main")).toBe(main)
      expect(fake.tree("main").some(entry => entry.path === "content/posts/b.md")).toBe(false)
      // status() names the document before anyone tries to publish, and only that one.
      expect(await posts.status("a")).toMatchObject({ state: "changed", published: textSha(page("A main")), conflict: { base: a.digest } })
      expect((await posts.status()).filter(entry => entry.conflict).map(entry => entry.id)).toEqual(["a"])
      // A save that names the published version resolves it. The publish merged `main` into the draft.
      vi.advanceTimersByTime(6_000)
      const draft = (await posts.raw("a", { ref: "draft" }))!
      await posts.save("a", { data: { title: "A draft" }, body: "" }, { ifDigest: draft.digest, ifPublishedDigest: textSha(page("A main")) })
      expect((await posts.status("a"))?.conflict).toBeUndefined()
      expect((await content.publish()).documents.map(document => document.id)).toEqual(["a", "b"])
    })

    it("lets the Console compare and resolve a document that changed on both branches", async () => {
      const { posts, content } = await setup({ authorize: () => true })
      const actions = createContentConsoleActions({ default: content })
      const context = { user: { id: "joy", name: "Joy" } }
      const a = (await posts.raw("a"))!
      await posts.save("a", { data: { title: "A draft" }, body: "" }, { ifDigest: a.digest })
      onMain({ "content/posts/a.md": page("A main") })
      const site = textSha(page("A main"))

      // The refusal says the site changed, not that someone saved a newer draft.
      const refused = await Promise.resolve(actions.publish({ collection: "posts", expect: [{ id: "a", digest: (await posts.raw("a", { ref: "draft" }))!.digest }] }, context)).catch((error: unknown) => error)
      expect(readViteHubConsoleActionFailure(refused)).toMatchObject({
        status: 409,
        code: "WORKSPACE_CONFLICT",
        message: "1 document also changed on the site after the draft started from it. Nothing was published.",
        details: { ref: "published", documents: [{ id: "a", actual: site }] },
      })
      const opened = (await actions.get({ collection: "posts", id: "a" }, context))!
      expect(opened.conflict).toEqual({ published: site })
      expect((await actions.list({ collection: "posts" }, context)).items.find(item => item.id === "a")?.conflict).toEqual({ published: site })
      expect(await actions.get({ collection: "posts", id: "a", ref: "published" }, context)).toMatchObject({ data: { title: "A main" }, digest: site })

      // Keep my draft: the save names the site version that was compared, and publishing works again.
      const kept = await actions.save({ collection: "posts", id: "a", data: opened.data, body: opened.body, ifDigest: opened.digest, ifPublishedDigest: site }, context)
      expect(kept.conflict).toBeUndefined()
      expect((await actions.publish({ collection: "posts", expect: [{ id: "a", digest: kept.digest }] }, context)).documents).toEqual([{ collection: "posts", id: "a", change: "update" }])
    })

    it("merges edits to different words of one document, and keeps a conflict on the same words", async () => {
      const { posts, content } = await setup({ files: { "content/posts/a.md": page("A", "Monks bless the couple. Guests sit on the left.\n") } })
      const a = (await posts.raw("a", { ref: "draft" }))!
      await posts.save("a", { data: { title: "A" }, body: "Monks bless the couple with water. Guests sit on the left.\n" }, { ifDigest: a.digest })
      onMain({ "content/posts/a.md": page("A main", "Monks bless the couple. Guests of the groom sit on the left.\n") })
      // The next write brings main in. Both edits are in the draft, which now builds on main's version.
      await posts.save("b", { data: { title: "B" }, body: "" })
      vi.advanceTimersByTime(6_000)
      const merged = page("A main", "Monks bless the couple with water. Guests of the groom sit on the left.\n")
      expect((await posts.raw("a", { ref: "draft" }))?.text).toBe(merged)
      expect(await posts.status("a")).toMatchObject({ state: "changed" })
      // The sync merge before the save of b records which documents it merged.
      const sync = fake.commits.get(fake.commits.get(fake.head("vitehub/content")!)!.parents[0]!)!
      expect(sync.message).toContain("Bring published content into the draft")
      expect(sync.message).toContain('"merged":["content/posts/a.md"]')
      // Nothing reached main until a publish, which ships both edits.
      expect(fake.tree("main").find(entry => entry.path === "content/posts/a.md")?.sha).toBe(textSha(page("A main", "Monks bless the couple. Guests of the groom sit on the left.\n")))
      expect((await content.publish()).documents).toEqual([{ collection: "posts", id: "a", change: "update" }, { collection: "posts", id: "b", change: "add" }])
      expect(fake.tree("main").find(entry => entry.path === "content/posts/a.md")?.sha).toBe(textSha(merged))

      // The same words changed on both sides stay a conflict.
      const draft = (await posts.raw("a", { ref: "draft" }))!
      await posts.save("a", { data: { title: "A main" }, body: "Monks bless the couple with oil. Guests of the groom sit on the left.\n" }, { ifDigest: draft.digest })
      onMain({ "content/posts/a.md": page("A main", "Monks bless the couple with flowers. Guests of the groom sit on the left.\n") })
      await posts.save("b", { data: { title: "B again" }, body: "" })
      vi.advanceTimersByTime(6_000)
      expect((await posts.raw("a", { ref: "draft" }))?.text).toContain("with oil")
      await expect(content.publish()).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT", status: 409, details: { ref: "published", documents: [{ id: "a", expected: textSha(merged) }] } })
    })

    it("keeps an unresolved field conflict across later syncs of the same JSON document", async () => {
      const path = "content/posts/a.json"
      const base = '{"title":"A","count":1}'
      const { posts, content } = await setup({ path: ["content/posts/**/*.json"], files: { [path]: base } })
      const draft = { title: "Draft", count: 1 }
      await posts.save("a", { data: draft })
      onMain({ [path]: '{"title":"Main","count":1}' })
      await expect(content.publish()).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT", details: { documents: [{ id: "a", expected: textSha(base) }] } })

      // Git now uses the first sync as its base; Content must still use the unresolved document base.
      onMain({ [path]: '{"title":"Main","count":2}' })
      const main = fake.head("main")
      await expect(content.publish()).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT", details: { documents: [{ id: "a", expected: textSha(base) }] } })
      expect(fake.head("main")).toBe(main)
      expect(JSON.parse((await posts.raw("a", { ref: "draft" }))!.text)).toEqual({ title: "Draft", count: 1 })

      // Reviewing the published version explicitly still resolves the conflict.
      const published = (await posts.raw("a", { ref: "published" }))!
      const reviewed = { title: "Reviewed", count: 2 }
      await posts.save("a", { data: reviewed }, { ifPublishedDigest: published.digest })
      await expect(content.publish()).resolves.toMatchObject({ documents: [{ id: "a", change: "update" }] })
    })

    it("acknowledges published drafts across later main edits and partial publishes", async () => {
      const { posts, content } = await setup()
      await posts.save("a", { data: { title: "A draft" }, body: "" })
      await posts.save("b", { data: { title: "B draft" }, body: "" })
      await content.publish({ collection: "posts", ids: ["a"] })
      onMain({ "content/posts/a.md": page("A main") })
      fake.commit("vitehub/content", { "README.md": "Other edit" })
      vi.advanceTimersByTime(6_000)
      expect(await posts.status("a")).toMatchObject({ state: "published" })
      expect((await content.publish()).documents).toEqual([{ collection: "posts", id: "b", change: "add" }])
      expect((await posts.get("a"))?.data.title).toBe("A main")
      onMain({ "content/posts/b.md": page("B main") })
      await posts.save("c", { data: { title: "C" }, body: "" })
      expect((await content.publish()).documents).toEqual([{ collection: "posts", id: "c", change: "add" }])
      // A fresh edit after publication remains protected from concurrent main edits.
      const reviewed = (await posts.raw("a", { ref: "published" }))!
      await posts.save("a", { data: { title: "A again" }, body: "" }, { ifPublishedDigest: reviewed.digest })
      onMain({ "content/posts/a.md": page("A newer main") })
      await expect(content.publish()).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT" })
    })

    it.each(["git", "workspace"])("keeps publish protection after a %s commit without Content metadata", async (writer) => {
      const { posts, content, workspace } = await setup()
      await posts.save("b", { data: { title: "B" }, body: "" })
      onMain({ "content/posts/a.md": page("A2"), "content/posts/c.md": page("C") })
      if (writer === "git") {
        fake.commit("vitehub/content", { "content/posts/d.md": page("D") })
        vi.advanceTimersByTime(6_000)
      }
      else {
        const history = useWorkspace(workspace as never, { mode: "write" }).history
        await history.commit({ ref: "draft", ifHead: fake.head("vitehub/content")!, changes: { put: { "content/posts/d.md": page("D") } } })
      }
      expect(await posts.status("a")).toMatchObject({ state: "published" })
      // Check both direct publication and carrying recovered tracking into a subsequent Content save.
      if (writer === "workspace") await posts.save("e", { data: { title: "E" }, body: "" })
      expect((await content.publish()).documents.map(document => document.id)).toEqual(writer === "workspace" ? ["b", "d", "e"] : ["b", "d"])
      expect((await posts.get("a"))?.data.title).toBe("A2")
      expect((await posts.get("c"))?.data.title).toBe("C")
    })

    it("keeps the original conflict after a metadata-free draft commit", async () => {
      const { posts, content, workspace } = await setup()
      await posts.save("a", { data: { title: "A draft" }, body: "" })
      onMain({ "content/posts/a.md": page("A main") })
      const history = useWorkspace(workspace as never, { mode: "write" }).history
      await history.commit({ ref: "draft", ifHead: fake.head("vitehub/content")!, changes: { put: { "content/posts/b.md": page("B") } } })
      const main = fake.head("main")
      await expect(content.publish()).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT", details: { ref: "published", documents: [{ id: "a" }] } })
      expect(fake.head("main")).toBe(main)
    })

    it("refuses to publish a draft whose base cannot be established", async () => {
      const { content } = await setup()
      // An unrelated draft has no Content metadata or shared published revision.
      fake.commit("vitehub/content", { "content/posts/b.md": page("B") })
      const main = fake.head("main")
      await expect(content.publish()).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT", message: expect.stringContaining("cannot establish") })
      expect(fake.head("main")).toBe(main)
    })

    it.each([true, false])("recovers with one save of the reviewed published version (previous draft edit: %s)", async (edited) => {
      const { posts, content } = await setup()
      await posts.save("b", { data: { title: "B" }, body: "" })
      if (edited) await posts.save("a", { data: { title: "A draft" }, body: "" })
      onMain({ "content/posts/a.md": page("A main", "Main body\n") })
      // An existing draft edit stays conflicting. An untouched document first syncs the published edit.
      const blind = await posts.save("a", { data: { title: "A blind" }, body: "" })
      if (edited) await expect(content.publish()).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT" })
      const published = (await posts.get("a", { ref: "published" }))!
      await posts.save("a", { data: { title: "A reviewed" }, body: published.body }, {
        ifDigest: blind.digest,
        ifPublishedDigest: published.digest,
      })
      await content.publish()
      expect(await posts.get("a")).toMatchObject({ data: { title: "A reviewed" }, body: "Main body\n" })
    })

    it("records a reviewed base even when the saved draft bytes are unchanged", async () => {
      const { posts, content } = await setup()
      const input = { data: { title: "A draft" }, body: "" }
      const draft = await posts.save("a", input)
      onMain({ "content/posts/a.md": page("A main") })
      const published = (await posts.raw("a", { ref: "published" }))!
      const rebased = await posts.save("a", input, { ifDigest: draft.digest, ifPublishedDigest: published.digest })
      expect(rebased.revision).not.toBe(draft.revision)
      await content.publish()
      expect((await posts.get("a"))?.data.title).toBe("A draft")
    })

    it("rejects recovery when the reviewed published document moved", async () => {
      const { posts } = await setup()
      const published = (await posts.raw("a"))!
      await posts.save("a", { data: { title: "A draft" }, body: "" })
      onMain({ "content/posts/a.md": page("A main") })
      const draft = fake.head("vitehub/content")
      await expect(posts.save("a", { data: { title: "A reviewed" }, body: "" }, { ifPublishedDigest: published.digest }))
        .rejects.toMatchObject({ code: "WORKSPACE_CONFLICT", details: { ref: "published", expected: published.digest, actual: textSha(page("A main")) } })
      expect(fake.head("vitehub/content")).toBe(draft)
    })

    it("checks the live published head before recording a reviewed base", async () => {
      const { posts } = await setup()
      const input = { data: { title: "A draft" }, body: "" }
      const draft = await posts.save("a", input)
      const published = (await posts.raw("a", { ref: "published" }))!
      // The read cache still holds the reviewed revision; the commit must check the live branch.
      fake.commit("main", { "content/posts/a.md": page("A main") })
      await expect(posts.save("a", input, { ifDigest: draft.digest, ifPublishedDigest: published.digest }))
        .rejects.toMatchObject({ code: "WORKSPACE_CONFLICT", details: { ref: "published" } })
      expect(fake.head("vitehub/content")).toBe(draft.revision)
    })

    it("can acknowledge a published deletion and recreate the document", async () => {
      const { posts, content } = await setup()
      const input = { data: { title: "A draft" }, body: "" }
      const draft = await posts.save("a", input)
      fake.commit("main", { "content/posts/a.md": null })
      vi.advanceTimersByTime(6_000)
      await expect(content.publish()).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT" })
      expect(await posts.get("a", { ref: "published" })).toBeNull()
      await posts.save("a", input, { ifDigest: draft.digest, ifPublishedDigest: null })
      expect((await content.publish()).documents).toEqual([{ collection: "posts", id: "a", change: "add" }])
    })

    it("refuses to delete a document that was deleted or changed on main", async () => {
      const { posts, content } = await setup()
      await posts.remove("a")
      onMain({ "content/posts/a.md": page("A main") })
      await expect(content.publish()).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT", details: { ref: "published", documents: [{ id: "a" }] } })
      expect(fake.tree("main").some(entry => entry.path === "content/posts/a.md")).toBe(true)
    })

    it("starts the draft from the revision that ifDigest was checked against", async () => {
      const { posts } = await setup()
      const first = (await posts.raw("a"))!
      fake.commit("main", { "content/posts/a.md": page("A2") })
      // The Store still reports the earlier head for a few seconds, and the draft starts from exactly that one.
      await posts.save("b", { data: { title: "B" }, body: "" }, { ifDigest: null })
      const draft = fake.commits.get(fake.head("vitehub/content")!)!
      expect(draft.parents).toEqual([first.revision])
      expect(draft.tree.find(entry => entry.path === "content/posts/a.md")!.sha).toBe(first.digest)
    })

    it("publishes a document again after it was published and edited", async () => {
      const { posts, content } = await setup()
      await posts.save("b", { data: { title: "B" }, body: "" })
      await content.publish()
      await posts.save("b", { data: { title: "B2" }, body: "" })
      expect((await content.publish()).documents).toEqual([{ collection: "posts", id: "b", change: "update" }])
      expect((await posts.get("b"))?.data).toMatchObject({ title: "B2" })
    })
  })

  describe("with publish: pr", () => {
    const merges = () => fake.requests.filter(request => request.method === "POST" && request.path.endsWith("/merges"))

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] })
    })

    it("opens a pull request instead of committing to the published branch", async () => {
      const { posts, content } = await setup({ publish: "pr" })
      await posts.save("b", { data: { title: "B" }, body: "New\n" })
      const main = fake.head("main")
      const result = await content.publish()
      expect(result).toMatchObject({ pending: true, pullRequest: { number: 1, url: "https://github.com/onmax/repo/pull/1" }, documents: [{ collection: "posts", id: "b", change: "add" }] })
      expect(fake.head("main")).toBe(main)
      expect(fake.pulls).toHaveLength(1)
      expect(fake.pulls[0]).toMatchObject({ base: "main", draft: false })
      expect(fake.pulls[0]!.head).toMatch(/^vitehub\/publish\/[0-9a-f]{7}-\d{14}-[0-9a-f-]{36}$/)
      expect(fake.pulls[0]!.body).toContain("- `posts/b` (add)")
      const branch = fake.commits.get(fake.head(fake.pulls[0]!.head)!)!
      expect(branch.parents).toEqual([main])
      expect(branch.tree.some(entry => entry.path === "content/posts/b.md")).toBe(true)
      expect(result.revision!.id).toBe(fake.head(fake.pulls[0]!.head))
    })

    it("retries failed preparation after an abandoned reservation expires", async () => {
      const { posts, content } = await setup({ publish: "pr", database: false })
      await posts.save("b", { data: { title: "B" }, body: "" })
      vi.useFakeTimers({ toFake: ["Date"] })
      let preparingFails = true
      fake.respond(request => preparingFails && request.operation === "UpdateRefs"
        ? Response.json({ message: "Unavailable" }, { status: 503 }) : undefined)
      await expect(content.publish({ collection: "posts", ids: ["b"] })).rejects.toThrow()
      expect(fake.branchNames().filter(name => name.startsWith("vitehub/reservations/"))).toHaveLength(1)
      await expect(content.publish({ collection: "posts", ids: ["b"] })).rejects.toMatchObject({ code: "CONTENT_R0017" })
      vi.advanceTimersByTime(5 * 60_000 + 1)
      preparingFails = false
      const result = await content.publish({ collection: "posts", ids: ["b"] })
      expect(result.pullRequest?.number).toBe(1)
      expect(fake.branchNames().filter(name => name.startsWith("vitehub/reservations/"))).toEqual([])
    })

    it("keeps an ambiguous PR creation reserved until GitHub reports its result", async () => {
      const { posts, content } = await setup({ publish: "pr", database: false })
      await posts.save("b", { data: { title: "B" }, body: "" })
      vi.useFakeTimers({ toFake: ["Date"] })
      let openingFails = true
      fake.respond(request => openingFails && request.method === "POST" && request.path.endsWith("/pulls")
        ? Response.json({ message: "Unknown outcome" }, { status: 503 }) : undefined)
      await expect(content.publish({ collection: "posts", ids: ["b"] })).rejects.toThrow("503")
      const [branch] = fake.branchNames().filter(name => name.startsWith("vitehub/publish/"))
      expect(branch).toBeDefined()
      openingFails = false
      vi.advanceTimersByTime(5 * 60_000 + 1)
      await expect(content.publish({ collection: "posts", ids: ["b"] })).rejects.toMatchObject({ code: "CONTENT_R0017" })
      fake.openPull(branch!, "main", "Late publish")
      const fresh = await setup({ publish: "pr", database: false, seed: false })
      expect((await fresh.posts.status("b"))?.pullRequest?.number).toBe(1)
      await expect(fresh.content.publish({ collection: "posts", ids: ["b"] })).rejects.toMatchObject({ code: "CONTENT_R0017" })
      expect(fake.pulls).toHaveLength(1)
    })

    it.each(["staging", "published"])("stops treating a retargeted pull request as a pending publish (base: %s)", async (base) => {
      const { posts, content } = await setup({ publish: "pr", database: false })
      await posts.save("b", { data: { title: "B" }, body: "" })
      await content.publish({ collection: "posts", ids: ["b"] })
      fake.setBranch(base, fake.head("main")!, fake.tree("main"))
      fake.pulls[0]!.base = base
      const fresh = await setup({ publish: "pr", database: false, seed: false })
      expect((await fresh.posts.status()).find(document => document.id === "b")?.pullRequest).toBeUndefined()
      const result = await fresh.content.publish({ collection: "posts", ids: ["b"] })
      expect(result.pullRequest?.number).toBe(2)
      expect(fake.pulls[1]?.base).toBe("main")
    })

    it.each([false, true])("publishes disjoint documents from one draft in the same second (concurrent: %s)", async (concurrent) => {
      const { posts, content } = await setup({ publish: "pr" })
      await posts.save("b", { data: { title: "B" }, body: "" })
      await posts.save("c", { data: { title: "C" }, body: "" })
      const publish = (id: string) => content.publish({ collection: "posts", ids: [id] })
      const results = concurrent ? await Promise.all([publish("b"), publish("c")]) : [await publish("b"), await publish("c")]
      expect(results.map(result => result.pullRequest?.number)).toEqual([1, 2])
      expect(new Set(fake.pulls.map(pull => pull.head)).size).toBe(2)
    })

    it.each(["same", "partial", "none"])("coordinates separate runtimes (overlap: %s)", async (overlap) => {
      const first = await setup({ publish: "pr", database: false })
      await first.posts.save("b", { data: { title: "B" }, body: "" })
      await first.posts.save("c", { data: { title: "C" }, body: "" })
      await first.posts.save("d", { data: { title: "D" }, body: "" })
      const second = await setup({ publish: "pr", database: false, seed: false })
      // Prime independent Store caches before either instance opens a PR.
      await Promise.all([first.posts.status(), second.posts.status()])
      const results = await Promise.allSettled([
        first.content.publish({ collection: "posts", ids: overlap === "partial" ? ["b", "c"] : ["b"] }),
        second.content.publish({ collection: "posts", ids: overlap === "partial" ? ["c", "d"] : [overlap === "same" ? "b" : "c"] }),
      ])
      expect(results.filter(result => result.status === "fulfilled")).toHaveLength(overlap === "none" ? 2 : 1)
      expect(fake.pulls).toHaveLength(overlap === "none" ? 2 : 1)
      expect(fake.branchNames().filter(name => name.startsWith("vitehub/reservations/"))).toEqual([])
      if (overlap !== "none") {
        // The losing instance still has its stale preflight cache, so it must recheck under the shared reservation.
        const loser = results[0]!.status === "fulfilled" ? second : first
        await expect(loser.content.publish({ collection: "posts", ids: [overlap === "partial" ? "c" : "b"] })).rejects.toMatchObject({ code: "CONTENT_R0017" })
        expect(fake.pulls).toHaveLength(1)
      }
    })

    it("checks Content validation before a direct history merge publishes a draft", async () => {
      const { posts, workspace } = await setup({ publish: "pr" })
      // SAFETY: Deliberately invalid runtime fields must stay draft-only even when a caller merges refs directly.
      await posts.save("b", { data: { title: 123 as never }, body: "" })
      const main = fake.head("main")
      await expect(useWorkspace(workspace, { mode: "write" }).history.merge!({ from: "draft", into: "published" })).rejects.toThrow()
      expect(fake.head("main")).toBe(main)
      expect(fake.branchNames().filter(name => name.startsWith("vitehub/merge/"))).toEqual([])
    })

    it("returns the pull request from the Console publish action", async () => {
      const { posts, workspace } = await setup({ publish: "pr" })
      const saved = await posts.save("b", { data: { title: "B" }, body: "" })
      const editor = defineContent({
        extends: [pullRequests, { workspace }] as const,
        collections: { posts: documents({ path: "content/posts/**/*.md", fields: { title: z.string() } }) },
        authorize: () => true,
        logger: false,
      })
      cleanup.push(() => editor.dispose())
      const result = await createContentConsoleActions({ default: editor }).publish({ collection: "posts", expect: [{ id: "b", digest: saved.digest }] }, { user: { id: "ada" } } as never)
      expect(result).toMatchObject({ documents: [{ id: "b", change: "add" }], pullRequest: { number: 1, url: "https://github.com/onmax/repo/pull/1" } })
    })

    it("shows the pull request on the documents until the published branch has their bytes", async () => {
      const { posts, content } = await setup({ publish: "pr" })
      await posts.save("b", { data: { title: "B" }, body: "" })
      await posts.save("a", { data: { title: "A edited" }, body: "" })
      await content.publish({ collection: "posts", ids: ["b"] })
      vi.advanceTimersByTime(6_000)
      const pr = { number: 1, url: "https://github.com/onmax/repo/pull/1" }
      expect(await posts.status("b")).toMatchObject({ state: "draft", pullRequest: pr })
      expect((await posts.status("a"))?.pullRequest).toBeUndefined()
      fake.mergePullRequest(1)
      vi.advanceTimersByTime(6_000)
      expect(await posts.status("b")).toMatchObject({ state: "published" })
      expect((await posts.status("b"))?.pullRequest).toBeUndefined()
      expect(await posts.get("b")).toMatchObject({ data: { title: "B" } })
    })

    it("applies the conflict rules of commit mode and opens nothing", async () => {
      const { posts, content } = await setup({ publish: "pr" })
      const a = (await posts.raw("a"))!
      await posts.save("a", { data: { title: "A draft" }, body: "" }, { ifDigest: a.digest })
      vi.advanceTimersByTime(6_000)
      fake.commit("main", { "content/posts/a.md": page("A main") })
      vi.advanceTimersByTime(6_000)
      await expect(content.publish()).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT", details: { ref: "published", documents: [{ id: "a" }] } })
      expect(fake.pulls).toHaveLength(0)
      expect([...fake.commits.values()].length).toBeGreaterThan(0)
    })

    it("fails when GitHub refuses the pull request, and leaves no publish branch behind", async () => {
      const { posts, content } = await setup({ publish: "pr" })
      await posts.save("b", { data: { title: "B" }, body: "" })
      fake.respond(request => request.path.endsWith("/pulls") && request.method === "POST" ? Response.json({ message: "Validation Failed: nope" }, { status: 422 }) : undefined)
      await expect(content.publish()).rejects.toThrow("422")
      expect(fake.pulls).toHaveLength(0)
      expect(fake.branchNames().filter(name => name.startsWith("vitehub/publish/"))).toEqual([])
      // The draft keeps its change.
      expect(await posts.status("b")).toMatchObject({ state: "draft" })
    })

    it("refuses to publish a document that an open pull request already publishes", async () => {
      const { posts, content } = await setup({ publish: "pr" })
      await posts.save("b", { data: { title: "B" }, body: "" })
      await content.publish()
      vi.advanceTimersByTime(6_000)
      await expect(content.publish()).rejects.toMatchObject({
        code: "CONTENT_R0017",
        message: expect.stringContaining("posts/b: pull request #1 (https://github.com/onmax/repo/pull/1)"),
      })
      expect(fake.pulls).toHaveLength(1)
      // Other documents are not held back.
      await posts.save("c", { data: { title: "C" }, body: "" })
      expect((await content.publish({ collection: "posts", ids: ["c"] })).pullRequest).toMatchObject({ number: 2 })
    })

    it("finds the pending documents of a pull request whose branch has no Content trailer", async () => {
      const { posts, content } = await setup({ publish: "pr" })
      await posts.save("b", { data: { title: "B" }, body: "" })
      await content.publish()
      // Another tool rewrote the commit, so the message has no trailer.
      fake.commits.get(fake.head(fake.pulls[0]!.head)!)!.message = "Publish by hand"
      vi.advanceTimersByTime(6_000)
      expect(await posts.status("b")).toMatchObject({ pullRequest: { number: 1 } })
      expect(fake.requests.some(request => request.path.endsWith("/git/matching-refs/heads/vitehub/publish/"))).toBe(true)
    })

    it("keeps all pending documents after another commit is added to the publish branch", async () => {
      const { posts, content } = await setup({ publish: "pr" })
      await posts.save("b", { data: { title: "B" }, body: "" })
      await content.publish()
      fake.commit(fake.pulls[0]!.head, { "README.md": "Updated on GitHub" })
      vi.advanceTimersByTime(6_000)

      expect(await posts.status("b")).toMatchObject({ pullRequest: { number: 1 } })
      await expect(content.publish()).rejects.toMatchObject({ code: "CONTENT_R0017" })
    })

    it("writes the pull request title on one line and the message in code", async () => {
      const { posts, content } = await setup({ publish: "pr" })
      await posts.save("b", { data: { title: "B" }, body: "" })
      const message = `Ping @octocat about #12\n${"x".repeat(300)}\n\`\`\`rm\`\`\``
      await content.publish({ message })
      const [pull] = fake.pulls
      expect(pull!.title).not.toMatch(/[\n\r]/)
      expect(pull!.title.length).toBeLessThanOrEqual(200)
      expect(pull!.title).toContain("@\u200Boctocat")
      expect(pull!.title).toContain("#\u200B12")
      expect(pull!.body).toContain("- `posts/b` (add)")
      expect(pull!.body).toContain("````\nPing @octocat about #12")
    })

    describe.each(["merge", "squash", "rebase"] as const)("after a %s merge of its own pull request", (method) => {
      it("keeps the edit made while the pull request was open, and publishes it", async () => {
        const { posts, content } = await setup({ publish: "pr" })
        await posts.save("b", { data: { title: "B1" }, body: "" })
        await content.publish()
        // The author keeps editing while the pull request waits.
        await posts.save("b", { data: { title: "B2" }, body: "" })
        fake.mergePullRequest(1, method)
        vi.advanceTimersByTime(6_000)
        // The next write brings main into the draft. Main holds the draft's earlier version of b, which is no conflict.
        await posts.save("c", { data: { title: "C" }, body: "" })
        expect((await posts.raw("b", { ref: "draft" }))!.text).toContain("B2")
        const head = fake.commits.get(fake.head("vitehub/content")!)!
        const synced = fake.commits.get(head.parents[0]!)!
        expect(synced.parents).toHaveLength(2)
        const result = await content.publish()
        expect(result.documents).toEqual([
          { collection: "posts", id: "b", change: "update" },
          { collection: "posts", id: "c", change: "add" },
        ])
        expect(result.pullRequest).toMatchObject({ number: 2 })
      })

      it("recognizes its pending publish across unrelated draft syncs", async () => {
        const { posts, content } = await setup({ publish: "pr" })
        await posts.save("b", { data: { title: "B1" }, body: "" })
        await content.publish()
        await posts.save("b", { data: { title: "B2" }, body: "" })
        for (const title of ["A2", "A3"]) {
          fake.commit("main", { "content/posts/a.md": page(title) })
          vi.advanceTimersByTime(6_000)
          await posts.save("c", { data: { title }, body: "" })
          expect((await posts.raw("a", { ref: "draft" }))!.text).toContain(title)
        }
        fake.mergePullRequest(1, method)
        vi.advanceTimersByTime(6_000)
        await expect(content.publish()).resolves.toMatchObject({
          pullRequest: { number: 2 },
          documents: expect.arrayContaining([{ collection: "posts", id: "b", change: "update" }]),
        })
        expect((await posts.raw("b", { ref: "draft" }))!.text).toContain("B2")
      })

      it("recognizes its own publish after more than one page of later draft revisions", async () => {
        const { posts, content } = await setup({ publish: "pr" })
        await posts.save("b", { data: { title: "B0" }, body: "" })
        await content.publish()
        for (let i = 1; i <= 35; i++) await posts.save("b", { data: { title: `B${i}` }, body: "" })
        fake.mergePullRequest(1, method)
        vi.advanceTimersByTime(6_000)
        await posts.save("c", { data: { title: "C" }, body: "" })
        await expect(content.publish()).resolves.toMatchObject({ pullRequest: { number: 2 } })
      })

      it("recognizes its own deletion when the draft recreated the document", async () => {
        const { posts, content } = await setup({ publish: "pr" })
        await posts.remove("a")
        await content.publish()
        await posts.save("a", { data: { title: "Recreated" }, body: "" })
        fake.mergePullRequest(1, method)
        vi.advanceTimersByTime(6_000)
        await posts.save("c", { data: { title: "C" }, body: "" })
        await expect(content.publish()).resolves.toMatchObject({ pullRequest: { number: 2 }, documents: expect.arrayContaining([{ collection: "posts", id: "a", change: "add" }]) })
      })

      it("shows the merged publish in the published history of the document", async () => {
        const { posts, content } = await setup({ publish: "pr" })
        await posts.save("b", { data: { title: "B1" }, body: "" })
        await content.publish()
        fake.mergePullRequest(1, method)
        vi.advanceTimersByTime(6_000)
        const { revisions } = await content.revisions("posts", "b", { ref: "published" })
        expect(revisions).toHaveLength(1)
        expect(fake.commits.get(revisions[0]!.id)!.tree.some(entry => entry.path === "content/posts/b.md")).toBe(true)
      })
    })

    it.each([false, true])("keeps an independent historical published state conflicting (deletion: %s)", async (deletion) => {
      const { posts, content } = await setup({ publish: "pr" })
      fake.commit("main", { "content/posts/a.md": deletion ? null : page("Old") })
      fake.commit("main", { "content/posts/a.md": page("Base") })
      await posts.save("a", { data: { title: "Draft" }, body: "" })
      fake.commit("main", { "content/posts/a.md": deletion ? null : page("Old") })
      vi.advanceTimersByTime(6_000)
      await posts.save("b", { data: { title: "B" }, body: "" })
      await expect(content.publish()).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT", details: { ref: "published", documents: [{ id: "a" }] } })
      expect(fake.pulls).toHaveLength(0)
    })

    it("does not treat inherited history before a document sync as its own publish", async () => {
      const { posts, content } = await setup({ publish: "pr" })
      await posts.save("b", { data: { title: "B" }, body: "" })
      fake.commit("main", { "content/posts/a.md": page("A2") })
      vi.advanceTimersByTime(6_000)
      await posts.save("c", { data: { title: "C" }, body: "" })
      expect((await posts.raw("a", { ref: "draft" }))!.text).toContain("A2")
      await posts.save("a", { data: { title: "Draft" }, body: "" })
      fake.commit("main", { "content/posts/a.md": page("A") })
      vi.advanceTimersByTime(6_000)
      await expect(content.publish()).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT", details: { documents: [{ id: "a" }] } })
      expect(fake.pulls).toHaveLength(0)
    })

    it("keeps syncing other documents while one conflicts with the published branch", async () => {
      const { posts, content } = await setup()
      const a = (await posts.raw("a"))!
      await posts.save("a", { data: { title: "A draft" }, body: "" }, { ifDigest: a.digest })
      await posts.save("b", { data: { title: "B" }, body: "" })
      vi.advanceTimersByTime(6_000)
      const main = fake.commit("main", { "content/posts/a.md": page("A main"), "content/posts/d.md": page("D") })
      vi.advanceTimersByTime(6_000)
      // The write merges main. Document a conflicts and stays as the draft has it; d arrives.
      await posts.save("c", { data: { title: "C" }, body: "" })
      const tree = new Map(fake.tree("vitehub/content").map(entry => [entry.path, entry.sha]))
      expect(tree.get("content/posts/d.md")).toBe(textSha(page("D")))
      expect((await posts.raw("a", { ref: "draft" }))!.text).toContain("A draft")
      const merge = fake.commits.get(fake.commits.get(fake.head("vitehub/content")!)!.parents[0]!)!
      expect(merge.parents[1]).toBe(main)
      expect(merge.message).toContain('"conflicts":["content/posts/a.md"]')
      // The conflict does not come back for every write.
      const attempts = merges().length
      await posts.save("e", { data: { title: "E" }, body: "" })
      expect(merges()).toHaveLength(attempts)
      // Publish names the document that both sides changed, and publishes the others when they are chosen.
      await expect(content.publish()).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT", details: { ref: "published", documents: [{ id: "a" }] } })
      expect((await content.publish({ collection: "posts", ids: ["b", "c"] })).documents.map(document => document.id)).toEqual(["b", "c"])
    })

    it("merges published content into the draft on writes, and not on reads", async () => {
      const { posts } = await setup()
      await posts.save("b", { data: { title: "B" }, body: "" })
      const draft = fake.head("vitehub/content")!
      vi.advanceTimersByTime(6_000)
      const added = fake.commit("main", { "content/posts/c.md": page("C"), "content/posts/a.md": page("A2") })
      vi.advanceTimersByTime(6_000)
      expect((await posts.list({ ref: "draft" })).items.map(item => item.id)).toEqual(["a", "b"])
      await posts.status()
      expect(merges()).toHaveLength(0)
      await posts.save("b", { data: { title: "B2" }, body: "" })
      expect(merges()).toHaveLength(1)
      const saved = fake.commits.get(fake.head("vitehub/content")!)!
      const merged = fake.commits.get(saved.parents[0]!)!
      expect(merged.parents).toEqual([draft, added])
      expect(merged.message).toContain("Vitehub-Metadata:")
      expect(saved.message).toContain(added)
      expect((await posts.list({ ref: "draft" })).items.map(item => item.id)).toEqual(["a", "b", "c"])
      expect(await posts.status("a")).toMatchObject({ state: "published" })
      // The same pair costs no request.
      await posts.save("b", { data: { title: "B3" }, body: "" })
      expect(merges()).toHaveLength(1)
    })

    it("goes on without the merge when GitHub refuses it, and warns once", async () => {
      const { posts } = await setup()
      await posts.save("b", { data: { title: "B" }, body: "" })
      vi.advanceTimersByTime(6_000)
      fake.commit("main", { "content/posts/c.md": page("C") })
      vi.advanceTimersByTime(6_000)
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
      fake.respond(request => request.method === "POST" && request.path.endsWith("/merges") ? Response.json({ message: "Resource not accessible" }, { status: 403 }) : undefined)
      await expect(posts.save("b", { data: { title: "B2" }, body: "" })).resolves.toMatchObject({ data: { title: "B2" } })
      await posts.save("b", { data: { title: "B3" }, body: "" })
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls[0]![0]).toContain("could not bring")
      warn.mockRestore()
    })
  })

  it("keeps a collection of several globs at the repository root: save, publish, and resolve", async () => {
    const { content, posts, workspace } = await setup({
      path: ["docs/pages/**/*.md", "packages/*/docs/**/*.md"],
      files: {
        "README.md": "# Repo\n",
        "package.json": "{}\n",
        "docs/pages/index.md": page("Home"),
        "docs/other/z.md": page("Not a page"),
        "packages/core/docs/guide/start.md": page("Start"),
        "packages/core/src/notes.md": page("Not a doc"),
      },
      url: ({ id }) => id.replace(/^docs\/pages\//, "/").replace(/^packages\/([^/]+)\/docs\//, "/$1/").replace(/\/index$/, "") || "/",
    })
    // Only the files under the globs are documents. Their ids are the whole path, since the globs share no folder.
    expect((await posts.list()).items.map(item => item.id).sort()).toEqual(["docs/pages/index", "packages/core/docs/guide/start"])
    await expect(content.resolve("/")).resolves.toEqual({ collection: "posts", id: "docs/pages/index" })
    await expect(content.resolve("/core/guide/start/")).resolves.toEqual({ collection: "posts", id: "packages/core/docs/guide/start" })
    await expect(content.resolve("/other/z")).resolves.toBeNull()

    // A save in each glob lands on the draft branch at the repository path.
    const intro = await posts.save("docs/pages/intro", { data: { title: "Intro" }, body: "Hi\n" })
    expect(intro.path).toBe("docs/pages/intro.md")
    expect((await posts.save("packages/ui/docs/readme", { data: { title: "UI" }, body: "" })).path).toBe("packages/ui/docs/readme.md")
    await expect(posts.save("docs/other/new", { data: { title: "No" }, body: "" })).rejects.toMatchObject({ code: "CONTENT_DOCUMENT_OUTSIDE_COLLECTION", message: expect.stringContaining("outside collection") })
    await expect(content.resolve("/intro")).resolves.toBeNull()
    await expect(content.resolve("/intro", { ref: "draft" })).resolves.toEqual({ collection: "posts", id: "docs/pages/intro" })

    // Everything else in the repository stays closed to writers.
    const { useWorkspace } = await import("@vite-hub/workspace")
    const history = useWorkspace(workspace as never, { mode: "write" }).history
    const draft = (await history.head({ ref: "draft" }))!.id
    await expect(history.commit({ ref: "draft", ifHead: draft, changes: { put: { "packages/core/src/notes.md": { content: "x" } } } })).rejects.toThrow("does not allow writeFile")
    await expect(history.commit({ ref: "draft", ifHead: draft, changes: { put: { "README.md": { content: "x" } } } })).rejects.toThrow("does not allow writeFile")

    // Publish in commit mode copies the new documents and leaves the other files alone.
    const result = await content.publish()
    expect(result.documents).toEqual([
      { collection: "posts", id: "docs/pages/intro", change: "add" },
      { collection: "posts", id: "packages/ui/docs/readme", change: "add" },
    ])
    const tree = new Map(fake.tree("main").map(entry => [entry.path, entry.sha]))
    expect([...tree.keys()].sort()).toEqual([
      "README.md", "docs/other/z.md", "docs/pages/index.md", "docs/pages/intro.md", "package.json",
      "packages/core/docs/guide/start.md", "packages/core/src/notes.md", "packages/ui/docs/readme.md",
    ])
    expect(tree.get("README.md")).toBe(textSha("# Repo\n"))
    expect(tree.get("packages/core/src/notes.md")).toBe(textSha(page("Not a doc")))
    await expect(content.resolve("/intro")).resolves.toEqual({ collection: "posts", id: "docs/pages/intro" })
    await expect(content.resolve("/ui/readme")).resolves.toEqual({ collection: "posts", id: "packages/ui/docs/readme" })
    expect(await posts.status("docs/pages/intro")).toMatchObject({ state: "published" })
  })
})

describe("Content reads on the GitHub store", () => {
  /** Requests by shape, such as `GET /commits` or `GET /git/trees/:sha`. */
  const shapes = () => fake.requests.map(request => `${request.method} ${request.path.replace(/^\/repos\/onmax\/repo/, "").replace(/[0-9a-f]{40}/g, ":sha")}`)

  /** 30 documents, 60 commits on `main` that edit them, and a saved draft. */
  async function longHistory() {
    const files: Record<string, string> = { "README.md": "# Docs\n" }
    for (let index = 0; index < 30; index++) files[`content/posts/p${index}.md`] = page(`P${index}`)
    const setup = await setupWith(files)
    for (let index = 0; index < 60; index++) fake.commit("main", { [`content/posts/p${index % 30}.md`]: page(`P${index % 30}`, `Edit ${index}\n`) })
    await setup.posts.save("new", { data: { title: "New" }, body: "Draft\n" })
    return setup
  }

  async function setupWith(files: Record<string, string>) {
    return await setup({ files, publish: "pr", authorize: () => true })
  }

  it("reads the Console overview with a few requests, not one per commit or per document", async () => {
    const { content } = await longHistory()
    // A new runtime holds nothing in memory, like a server instance that just started.
    const workspace = `github-${process.pid}-${++workspaces}`
    registerWorkspace(workspace, {
      store: { driver: "github", repo: "onmax/repo", token: "token", branch: "main", root: "", refs: { published: "main", draft: "vitehub/content" } },
      rules: { "**": { write: false } },
    })
    const fresh = defineContent({ extends: [pullRequests, { workspace }] as const, collections: { posts: documents({ path: ["content/posts/**/*.md"], fields: { title: z.string() } }) }, logger: false, authorize: () => true })
    cleanup.push(() => fresh.dispose())
    fake.requests.length = 0
    const overview = await createContentConsoleActions({ default: fresh }).overview({}, { user: { id: "ada" } } as never)
    expect(overview.collections[0]).toMatchObject({ name: "posts", states: { draft: 1, published: 30, changed: 0, deleted: 0 }, changes: [{ id: "new", state: "draft", title: "New" }] })
    expect(overview.activity.map(entry => entry.action)).toEqual(["save"])
    const requests = shapes()
    expect(requests.filter(shape => shape.startsWith("GET /git/blobs/"))).toEqual([])
    expect(requests.filter(shape => shape === "GET /commits/:sha")).toEqual([])
    expect(requests.length).toBeLessThanOrEqual(10)
    // The same overview, read again, matches the one the first runtime reads.
    expect(await createContentConsoleActions({ default: content }).overview({}, { user: { id: "ada" } } as never)).toEqual(overview)
  })

  it("lists the Console pages with one file history request, not a tree per commit", async () => {
    const files: Record<string, string> = { "README.md": "# Docs\n" }
    for (let index = 0; index < 30; index++) files[`content/posts/p${index}.md`] = page(`P${index}`)
    const { posts } = await setupWith(files)
    // Each page changes once, a minute apart, and a commit outside the collection comes last.
    for (let index = 0; index < 30; index++) {
      fake.commit("main", { [`content/posts/p${index}.md`]: page(`P${index}`, `Edit ${index}\n`) }, { author: { date: new Date(Date.UTC(2026, 9, 20, 8, index)).toISOString(), name: "Ada" } })
    }
    fake.commit("main", { "README.md": "# Docs, again\n" }, { author: { date: "2026-10-21T08:00:00.000Z", name: "Ada" } })
    // Other branches list before the draft branch, as GitHub sorts them by name.
    for (const name of ["a", "b", "c", "d", "e", "f"]) {
      fake.branch(`feature/${name}`, "main")
      fake.commit(`feature/${name}`, { [`notes/${name}.md`]: `${name}\n` })
    }
    // A save, then a commit by another writer, so the status reads an older draft commit by its id.
    await posts.save("p1", { data: { title: "P1, draft" }, body: "Draft\n" })
    fake.commit("vitehub/content", { "README.md": "# Draft readme\n" })
    // A new runtime holds nothing in memory, like a server instance that just started.
    const workspace = `github-${process.pid}-${++workspaces}`
    registerWorkspace(workspace, {
      store: { driver: "github", repo: "onmax/repo", token: "token", branch: "main", root: "", refs: { published: "main", draft: "vitehub/content" } },
      rules: { "**": { write: false } },
    })
    const fresh = defineContent({ extends: [pullRequests, { workspace }] as const, collections: { posts: documents({ path: ["content/posts/**/*.md"], fields: { title: z.string() } }) }, logger: false, authorize: () => true })
    cleanup.push(() => fresh.dispose())
    fake.requests.length = 0
    const listed = await createContentConsoleActions({ default: fresh }).list({ collection: "posts", limit: 50, sort: { field: "title", direction: "asc" } }, { user: { id: "ada" } } as never)
    expect(listed.items).toHaveLength(30)
    for (const item of listed.items) {
      const index = Number(item.id.slice(1))
      if (index === 1) expect(item.updatedAt).not.toBeNull()
      else expect(item.updatedAt).toBe(new Date(Date.UTC(2026, 9, 20, 8, index)).toISOString())
    }
    const requests = shapes()
    expect(requests.filter(shape => shape.startsWith("GET /git/trees/")).length).toBeLessThanOrEqual(3)
    expect(requests.filter(shape => shape === "POST /graphql")).toHaveLength(1)
    // Finding the branch of an older draft commit asks the default and the draft branch, not every branch.
    expect(requests.filter(shape => shape.startsWith("GET /compare/")).length).toBeLessThanOrEqual(4)
    expect(requests.length).toBeLessThanOrEqual(16)
  })

  it("lists each page with the updatedAt that get() reads", async () => {
    const { posts } = await longHistory()
    const seen: Array<{ id: string, updatedAt: string | null }> = []
    let cursor: string | undefined
    do {
      const listed = await posts.list({ ref: "draft", limit: 7, ...(cursor ? { cursor } : {}) })
      seen.push(...listed.items.map(item => ({ id: item.id, updatedAt: item.updatedAt })))
      cursor = listed.nextCursor ?? undefined
    } while (cursor)
    expect(seen).toHaveLength(31)
    for (const item of seen) expect(item.updatedAt).toBe((await posts.get(item.id, { ref: "draft" }))!.updatedAt)
    // The Console sorts by updatedAt, a field that the collection types leave out.
    const sorted = await posts.list({ ref: "draft", sort: { field: "updatedAt" as never, direction: "desc" }, limit: 1 })
    expect(sorted.items[0]!.id).toBe("new")
  })

  it("asks GitHub for no schedules ref", async () => {
    const { posts } = await setup()
    await posts.status()
    expect(shapes().some(shape => shape.includes("schedules"))).toBe(false)
  })
})
