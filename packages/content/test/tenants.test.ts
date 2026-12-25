import { sql } from "drizzle-orm"
import { afterEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { openWorkspaceFiles } from "@vite-hub/workspace/internal/files"

import { documents } from "../src/collections.ts"
import { defineContent } from "../src/index.ts"
import { historyWorkspace } from "./history-workspace.ts"

import type { drizzle } from "drizzle-orm/libsql"
import type { ContentAuthorize } from "../src/index.ts"

const cleanup: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

const post = (title: string, body = "") => `---\ntitle: ${title}\n---\n${body}`
const ana = { id: "ana", name: "Ana" }
const ben = { id: "ben", name: "Ben" }
const historyTables = ["workspaces", "refs", "revisions", "objects", "metadata", "partitions"]

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  }
  catch (error) {
    return error
  }
  throw new Error("expected a rejection")
}

async function setup(authorize?: ContentAuthorize) {
  const databases: Array<ReturnType<typeof drizzle>> = []
  const workspace = await historyWorkspace(cleanup, { sessions: true, database: database => databases.push(database) })
  const database = databases[0]!
  const content = defineContent({
    workspace,
    tenants: true,
    collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) },
    ...(authorize ? { authorize } : {}),
    logger: false,
  })
  cleanup.push(() => content.dispose())
  const counts = async () => Object.fromEntries(await Promise.all(historyTables.map(async table =>
    [table, (await database.all<{ count: number }>(sql.raw(`select count(*) as count from workspace_history_${table}`)))[0]!.count] as const)))
  return { content, counts, database, workspace }
}

describe("tenants", { timeout: 30_000 }, () => {
  it("keeps the documents of each tenant apart from other tenants and from the base", async () => {
    const { content } = await setup()
    const a = content.tenant("a").collection("posts")
    const b = content.tenant("b").collection("posts")
    await a.save("hello", { data: { title: "In a" } })
    await content.tenant("a").publish()
    await b.save("hello", { data: { title: "In b" }, body: "Other text" })

    expect((await a.get("hello"))?.data.title).toBe("In a")
    expect((await b.get("hello", { ref: "draft" }))?.data.title).toBe("In b")
    expect(await b.get("hello")).toBeNull()
    expect(await content.base.collection("posts").get("hello")).toBeNull()
    expect(await content.base.collection("posts").get("hello", { ref: "draft" })).toBeNull()

    expect((await a.list()).items.map(item => item.id)).toEqual(["hello"])
    expect((await b.list()).items).toEqual([])
    expect((await content.base.collection("posts").list()).items).toEqual([])

    expect(await a.status("hello")).toMatchObject({ state: "published" })
    expect(await b.status("hello")).toMatchObject({ state: "draft" })
    expect(await content.base.collection("posts").status("hello")).toBeNull()
    expect(content.tenant("a").tenant).toBe("a")
    expect(content.base.tenant).toBeNull()
  })

  it("moves only the published head of the tenant that publishes", async () => {
    const { content } = await setup()
    await content.base.collection("posts").save("hello", { data: { title: "Base" } })
    await content.base.publish()
    await content.tenant("b").collection("posts").save("hello", { data: { title: "In b" } })
    await content.tenant("b").publish()
    const before = { base: await content.base.head("published"), b: await content.tenant("b").head("published") }

    await content.tenant("a").collection("posts").save("hello", { data: { title: "In a" } })
    const published = await content.tenant("a").publish()

    expect(published.revision?.id).toBe(await content.tenant("a").head("published"))
    expect({ base: await content.base.head("published"), b: await content.tenant("b").head("published") }).toEqual(before)
    expect((await content.base.collection("posts").get("hello"))?.data.title).toBe("Base")
  })

  it("keeps the trash of each tenant apart", async () => {
    const { content } = await setup()
    const a = content.tenant("a").collection("posts")
    await a.save("hello", { data: { title: "In a" } })
    await content.tenant("b").collection("posts").save("hello", { data: { title: "In b" } })
    await a.remove("hello")

    expect(await content.tenant("a").trash()).toMatchObject([{ collection: "posts", id: "hello" }])
    expect(await content.tenant("b").trash()).toEqual([])
    expect(await content.base.trash()).toEqual([])
    await a.restore("hello")
    expect((await a.get("hello", { ref: "draft" }))?.data.title).toBe("In a")
  })

  it("keeps edit leases per tenant, in session rows keyed by the tenant", async () => {
    const { content, database, workspace } = await setup()
    expect((await content.tenant("a").sessions.acquire("posts", "hello", { session: "tab-ana-0001", user: ana })).editing).toBe(true)
    expect((await content.tenant("b").sessions.acquire("posts", "hello", { session: "tab-ben-0001", user: ben })).editing).toBe(true)
    expect((await content.base.sessions.acquire("posts", "hello", { session: "tab-ben-0002", user: ben })).editing).toBe(true)
    await content.tenant("b").collection("posts").save("hello", { data: { title: "In b" } }, { session: "tab-ben-0001" })
    await expect(rejection(content.tenant("a").collection("posts").save("hello", { data: { title: "Taken" } }, { session: "tab-ben-0001" })))
      .resolves.toMatchObject({ code: "CONTENT_LEASE_HELD" })

    const rows = await database.all<{ workspace: string, user_id: string }>(sql`select workspace, user_id from vitehub_content_sessions order by workspace`)
    expect(rows).toEqual([
      { workspace, user_id: "ben" },
      { workspace: `${workspace}:a`, user_id: "ana" },
      { workspace: `${workspace}:b`, user_id: "ben" },
    ])
  })

  it("checks the leases of the tenant on outside Workspace commits to it", async () => {
    const { content, workspace } = await setup()
    await content.tenant("a").collection("posts").save("hello", { data: { title: "In a" } })
    await content.tenant("b").collection("posts").save("hello", { data: { title: "In b" } })
    await content.tenant("a").sessions.acquire("posts", "hello", { session: "tab-ana-0001", user: ana })
    const commit = async (tenant: string) => {
      const history = openWorkspaceFiles(workspace as never, { mode: "write", partition: tenant }).history
      const head = await history.head({ ref: "draft" })
      return await history.commit({ ref: "draft", ifHead: head!.id, changes: { put: { "posts/hello.md": post("Raw") } } })
    }

    await expect(rejection(commit("a"))).resolves.toMatchObject({ code: "CONTENT_LEASE_HELD" })
    await expect(commit("b")).resolves.toMatchObject({ ref: "draft" })
  })

  it("passes the tenant to authorize", async () => {
    const authorize = vi.fn<ContentAuthorize>(() => true)
    const { content } = await setup(authorize)

    expect(await content.tenant("a").can({ user: ana, action: "write", collection: "posts", id: "hello" })).toBe(true)
    expect(authorize).toHaveBeenLastCalledWith({ user: ana, action: "write", collection: "posts", id: "hello", tenant: "a" })
    await content.base.can({ user: ana, action: "publish", collection: "posts" })
    expect(authorize).toHaveBeenLastCalledWith({ user: ana, action: "publish", collection: "posts", tenant: null })
    await content.base.can({ action: "read" })
    expect(authorize).toHaveBeenLastCalledWith({ user: null, action: "read", tenant: null })
    await content.tenant("b").can({ action: "read" })
    expect(authorize).toHaveBeenLastCalledWith({ user: null, action: "read", tenant: "b" })
  })

  it("refuses tenants on the GitHub store when it defines Content", () => {
    expect(() => defineContent({
      store: { repo: "acme/site" },
      tenants: true,
      collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) },
      logger: false,
    })).toThrow(expect.objectContaining({ code: "CONTENT_TENANTS_STORE_UNSUPPORTED" }))
  })

  it("parses each tenant id once at the boundary", async () => {
    const { content } = await setup()
    for (const id of ["", "A", "a b", "a/b", "-a", "a-", ".a", "a.", "..", "a..b", "a".repeat(64), "a:b", 1]) {
      expect(() => Reflect.apply(content.tenant, content, [id]), JSON.stringify(id)).toThrow(expect.objectContaining({ code: "CONTENT_TENANT_ID_INVALID" }))
      await expect(rejection(Reflect.apply(content.tenants.remove, content.tenants, [id])), JSON.stringify(id)).resolves.toMatchObject({ code: "CONTENT_TENANT_ID_INVALID" })
    }
    for (const id of ["a", "a".repeat(63), "acme.example-1", "0"]) expect(content.tenant(id).tenant).toBe(id)
  })

  it("lists tenants that have content, writes nothing on reads, and does not reuse a removed id", async () => {
    const { content, counts } = await setup()
    const before = await counts()
    const ghost = content.tenant("ghost")
    expect((await ghost.collection("posts").list()).items).toEqual([])
    expect(await ghost.collection("posts").status()).toEqual([])
    expect(await ghost.head("published")).toBeNull()
    expect(await ghost.sessions.list()).toEqual([])
    expect(await content.tenants.list()).toEqual([])
    expect(await counts()).toEqual(before)

    await content.tenant("b").collection("posts").save("hello", { data: { title: "In b" } })
    await content.tenant("a").collection("posts").save("hello", { data: { title: "In a" } })
    expect(await content.tenants.list()).toEqual(["a", "b"])

    await content.tenants.remove("a")
    expect(await content.tenants.list()).toEqual(["b"])
    await expect(rejection(content.tenant("a").collection("posts").save("hello", { data: { title: "Again" } }))).resolves.toMatchObject({ code: "WORKSPACE_NOT_FOUND" })
    expect((await content.tenant("b").collection("posts").get("hello", { ref: "draft" }))?.data.title).toBe("In b")
  })

  it("keeps 64 tenant runtimes, and an evicted one keeps working", async () => {
    const { content } = await setup()
    const first = content.tenant("t0")
    expect(content.tenant("t0")).toBe(first)
    for (let index = 1; index <= 64; index++) content.tenant(`t${index}`)

    expect(content.tenant("t0")).not.toBe(first)
    await first.collection("posts").save("hello", { data: { title: "Evicted" } })
    expect((await first.collection("posts").get("hello", { ref: "draft" }))?.data.title).toBe("Evicted")
    expect((await content.tenant("t0").collection("posts").get("hello", { ref: "draft" }))?.data.title).toBe("Evicted")
  })
})
