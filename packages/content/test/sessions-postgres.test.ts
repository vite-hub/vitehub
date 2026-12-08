import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { sql } from "drizzle-orm"
import { getTableConfig } from "drizzle-orm/pg-core"
import { drizzle } from "drizzle-orm/postgres-js"
import postgres from "postgres"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { z } from "zod"

import { createBlobDatabaseWorkspaceStore } from "@vite-hub/workspace/blob-database"
import { registerWorkspace } from "@vite-hub/workspace/test"

import { createBlobStorage } from "../../blob/src/storage.ts"
import { createDriver } from "../../blob/src/drivers/fs.ts"
import { documents, singleton } from "../src/collections.ts"
import { contentSessionsSchema } from "../src/database-postgres.ts"
import { contentSessionTimeouts, defineContent } from "../src/index.ts"

const url = process.env.VITEHUB_TEST_POSTGRES_URL
const schema = `content_sessions_${randomUUID().replaceAll("-", "")}`
const admin = url ? postgres(url, { max: 1, onnotice: () => {} }) : undefined
const client = url ? postgres(url, { max: 4, connection: { search_path: schema }, onnotice: () => {} }) : undefined
const database = client ? drizzle({ client }) : undefined
const cleanup: Array<() => Promise<void> | void> = []
let workspaces = 0

const createTable = `CREATE TABLE vitehub_content_sessions (
  workspace text NOT NULL, collection text NOT NULL, document text NOT NULL, session text NOT NULL,
  user_id text NOT NULL, user_name text, user_image text, kind text NOT NULL,
  acquired_at bigint, renewed_at bigint NOT NULL, expires_at bigint NOT NULL, last_input_at bigint,
  PRIMARY KEY (workspace, collection, document, session)
)`

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

afterAll(async () => {
  try {
    await client?.end()
    if (admin) await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
  }
  finally {
    await admin?.end()
  }
})

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "vitehub-content-sessions-postgres-"))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const workspace = `sessions-postgres-${++workspaces}`
  registerWorkspace(workspace, { store: createBlobDatabaseWorkspaceStore({ blob: createBlobStorage(createDriver({ driver: "fs", base: join(root, "objects") })), database: database!, workspace }) })
  const content = defineContent({
    workspace,
    collections: {
      posts: documents({ path: "posts/*.md", fields: { title: z.string() } }),
      notes: documents({ path: "notes/*.md", fields: { title: z.string() }, editing: { lease: false } }),
      settings: singleton({ path: "settings.json", fields: { title: z.string() } }),
    },
    logger: false,
  })
  cleanup.push(() => content.dispose())
  const elapse = async (milliseconds: number, column: "expires_at" | "last_input_at" = "expires_at") => {
    await database!.execute(sql.raw(`update vitehub_content_sessions set ${column} = ${column} - ${milliseconds} where workspace = '${workspace}'`))
  }
  return { content, elapse }
}

const ana = { id: "ana", name: "Ana", image: "https://example.com/ana.png" }
const ben = { id: "ben", name: "Ben" }
const tabA = "tab-ana-0001"
const tabB = "tab-ben-0001"

describe.skipIf(!url)("Content sessions on Postgres", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    await admin!`CREATE SCHEMA ${admin!(schema)}`
  })

  beforeEach(async () => {
    await database!.execute(sql`DROP TABLE IF EXISTS vitehub_content_sessions`)
    await database!.execute(sql.raw(createTable))
  })

  it("ships the table that the migration creates", async () => {
    const config = getTableConfig(contentSessionsSchema.contentSessions)
    const rows = await client!<Array<{ column_name: string }>>`select column_name from information_schema.columns where table_schema = current_schema() and table_name = 'vitehub_content_sessions'`
    expect(config.columns.map(column => column.name).sort()).toEqual(rows.map(row => row.column_name).sort())
  })

  it("reports presence and lists who views a document", async () => {
    const { content } = await setup()
    const viewing = await content.sessions.report("posts", "hello", { session: tabA, user: ana, kind: "view" })
    expect(viewing).toMatchObject({ collection: "posts", id: "hello", editing: false, holder: null, lease: true })
    expect(Date.parse(viewing.sessions[0]!.expiresAt) - Date.parse(viewing.sessions[0]!.seenAt)).toBe(contentSessionTimeouts.presence)
    await content.sessions.report("posts", "other", { session: tabB, user: ben, kind: "view" })
    await content.sessions.report("settings", { session: tabB, user: ben, kind: "view" })
    expect((await content.sessions.list()).map(entry => `${entry.collection}/${entry.id}:${entry.user.id}`).sort()).toEqual(["posts/hello:ana", "posts/other:ben", "settings/settings:ben"])
    expect((await content.sessions.list("settings")).map(entry => entry.id)).toEqual(["settings"])
  })

  it("lets exactly one of two concurrent sessions acquire the lease", async () => {
    const { content } = await setup()
    const results = await Promise.all([
      content.sessions.acquire("posts", "hello", { session: tabA, user: ana }),
      content.sessions.acquire("posts", "hello", { session: tabB, user: ben }),
    ])
    expect(results.filter(result => result.editing)).toHaveLength(1)
    expect((await content.sessions.list("posts")).filter(entry => entry.kind === "edit")).toHaveLength(1)
  })

  it("renews the lease on reports, and drops it when the session views", async () => {
    const { content, elapse } = await setup()
    const holder = (await content.sessions.acquire("posts", "hello", { session: tabA, user: ana })).holder!
    expect(Date.parse(holder.expiresAt) - Date.parse(holder.since!)).toBe(contentSessionTimeouts.lease)
    await elapse(200_000)
    const renewed = await content.sessions.report("posts", "hello", { session: tabA, user: ana, kind: "edit" })
    expect(renewed.editing).toBe(true)
    expect(renewed.holder!.since).toBe(holder.since)
    expect(Date.parse(renewed.holder!.expiresAt) - Date.parse(renewed.now)).toBeGreaterThan(contentSessionTimeouts.lease - 1_000)
    expect(await content.sessions.report("posts", "hello", { session: tabA, user: ana, kind: "view" })).toMatchObject({ editing: false, holder: null })
    expect((await content.sessions.acquire("posts", "hello", { session: tabB, user: ben })).editing).toBe(true)
  })

  it("hands the lease over with takeover, and frees expired and idle leases", async () => {
    const { content, elapse } = await setup()
    await content.sessions.acquire("posts", "hello", { session: tabA, user: ana })
    expect(await content.sessions.acquire("posts", "hello", { session: tabB, user: ben })).toMatchObject({ editing: false, holder: { session: tabA } })
    expect(await content.sessions.acquire("posts", "hello", { session: tabB, user: ben, takeover: true })).toMatchObject({ editing: true, holder: { session: tabB } })
    const former = await content.sessions.report("posts", "hello", { session: tabA, user: ana, kind: "edit", input: true })
    expect(former.sessions.map(entry => [entry.session, entry.kind])).toEqual([[tabB, "edit"], [tabA, "view"]])
    await elapse(contentSessionTimeouts.idle + 1_000, "last_input_at")
    expect((await content.sessions.acquire("posts", "hello", { session: tabA, user: ana })).editing).toBe(true)
    await elapse(contentSessionTimeouts.lease + 1_000)
    expect(await content.sessions.list()).toEqual([])
  })

  it("lets several sessions edit without leases, and frees presence on release", async () => {
    const { content } = await setup()
    await content.sessions.report("notes", "a", { session: tabA, user: ana, kind: "edit" })
    const both = await content.sessions.report("notes", "a", { session: tabB, user: ben, kind: "edit" })
    expect(both.sessions.map(entry => entry.kind)).toEqual(["edit", "edit"])
    await content.sessions.release("notes", "a", { session: tabA })
    await content.sessions.release("notes", "a", { session: tabB })
    expect(await content.sessions.list()).toEqual([])
  })

  it("names the fix when the Database has no sessions table", async () => {
    await database!.execute(sql`DROP TABLE vitehub_content_sessions`)
    const { content } = await setup()
    await expect(content.sessions.list()).rejects.toMatchObject({ code: "CONTENT_R0012" })
  })
})
