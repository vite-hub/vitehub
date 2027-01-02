import { PGlite } from "@electric-sql/pglite"
import { installHubEventEmitter } from "@vite-hub/runtime/internal/hub-events"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/pglite"
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest"

import { createEvents, installEventListeners, installEventsSeam, on } from "../../database/src/runtime/events.ts"
import { createOutbox } from "../../database/src/runtime/outbox.ts"
import { runPostgresBatch } from "../../database/src/runtime/postgres-batch.ts"
import { trackPostgresTransactionScopes } from "../../database/src/runtime/postgres-transaction.ts"
import { defineComments, defineCommentSubject } from "../src/index.ts"
import { installComments } from "../src/install.ts"
import { commentsPostgresSchema } from "../src/operations-core/database/postgres.ts"
import { createCommentsStore } from "../src/operations-core/store.ts"
import { tenantCommentsStore } from "../src/operations-core/tenant-store.ts"
import { commentsTables } from "../src/tables.ts"
import { ada } from "./harness.ts"

import type { BatchItem } from "drizzle-orm/batch"
import type { CommentWrites } from "../src/index.ts"
import type { CommentsDatabase, CommentsTables } from "../src/operations-core/store.ts"

const tables = {
  commentCounters: commentsPostgresSchema.vitehubCommentCounters,
  commentMessages: commentsPostgresSchema.vitehubCommentMessages,
  commentThreads: commentsPostgresSchema.vitehubCommentThreads,
} as unknown as CommentsTables

const migration = commentsTables
  .filter(statement => !statement.includes("forge"))
  .map(statement => statement.replaceAll("`", "\"").replaceAll(" integer", " bigint"))

const client = new PGlite()
const pglite = drizzle({ client })

function withBatch(failAt?: number): CommentsDatabase {
  const batch = async (queries: readonly BatchItem<"pg">[]) => {
    const group = failAt === undefined ? queries : [...queries.slice(0, failAt), pglite.execute(sql`select 1 / 0`), ...queries.slice(failAt)]
    return await runPostgresBatch(pglite, group)
  }
  return new Proxy(pglite, {
    has: () => false,
    get: (target, property) => property === "batch" ? batch : Reflect.get(target, property),
  }) as unknown as CommentsDatabase
}

async function count(table: string) {
  const result = await client.query<{ total: number }>(`select count(*)::int as total from ${table}`)
  return result.rows[0]!.total
}

function open(database: CommentsDatabase) {
  const comments = defineComments({ subjects: [defineCommentSubject({ kind: "doc", scope: () => "doc:one" })] })
  installComments(comments, { database, dialect: "postgresql", tables })
  return comments
}

describe("comments on the Postgres db.batch()", () => {
  beforeAll(async () => {
    for (const statement of migration) await client.exec(statement)
  })
  afterAll(async () => {
    await client.close()
  })

  it("keeps the thread and its first message together when a statement in the batch fails", async () => {
    await expect(open(withBatch(1)).create({ subject: { kind: "doc", id: "a" }, body: "first", author: ada })).rejects.toThrow()
    expect(await count("vitehub_comment_threads")).toBe(0)
    expect(await count("vitehub_comment_messages")).toBe(0)
    const counter = await client.query<{ next: number }>("select next from vitehub_comment_counters where scope = 'doc:one'")
    expect(counter.rows.map(row => Number(row.next))).toEqual([1])
  })

  it("writes the counter, the thread and the message in one batch when no statement fails", async () => {
    const [error, thread] = await open(withBatch()).create({ subject: { kind: "doc", id: "a" }, body: "first", author: ada })
    expect(error).toBeUndefined()
    expect(thread?.n).toBe(1)
    expect(await count("vitehub_comment_threads")).toBe(1)
    expect(await count("vitehub_comment_messages")).toBe(1)
  })

  it.each([["db.batch()", withBatch()], ["a transaction", pglite as unknown as CommentsDatabase]])("saves the app's writes with a change through %s, or keeps both out", async (_, database) => {
    await client.exec("create table if not exists history (kind text not null)")
    await client.exec("delete from history")
    const comments = open(database)
    const [, thread] = await comments.create({ subject: { kind: "doc", id: "writes" }, body: "first", author: ada })
    const line: CommentWrites = (changed, target) => {
      if (!target.execute) throw new Error("Expected Postgres")
      return [target.execute(sql`insert into history select 'reopen' where ${changed}`)]
    }
    await comments.resolve(thread!.id, { by: ada })
    await expect(comments.reopen(thread!.id, { by: ada, writes: (changed, target) => {
      if (!target.execute) throw new Error("Expected Postgres")
      return [...line(changed, target), target.execute(sql`select 1 / 0`)]
    } })).rejects.toThrow()
    expect(await count("history")).toBe(0)
    expect((await comments.get(thread!.id))[1]?.status).toBe("resolved")
    await comments.reopen(thread!.id, { by: ada, writes: line })
    await comments.reopen(thread!.id, { by: ada, writes: line })
    expect(await count("history")).toBe(1)
    expect((await comments.get(thread!.id))[1]?.status).toBe("open")
    await comments.edit(thread!.messages[0]!.id, { body: "second" }, { by: ada, writes: line })
    await comments.remove(thread!.id, { by: ada, writes: line })
    expect(await count("history")).toBe(3)
  })

  it("checks the thread timestamp on Postgres even when an edit keeps the message id", async () => {
    const comments = open(withBatch())
    const [, thread] = await comments.create({ subject: { kind: "doc", id: "b" }, body: "Original", author: ada })
    const [editError] = await comments.edit(thread!.messages[0]!.id, { body: "Clarification" })
    expect(editError).toBeUndefined()
    const [error] = await comments.resolve(thread!.id, { by: ada, ifUpdatedAt: thread!.updatedAt })
    expect(error?.code).toBe("COMMENTS_THREAD_CHANGED")
    const [, current] = await comments.get(thread!.id)
    expect(current?.status).toBe("open")
    const [, resolved] = await comments.resolve(thread!.id, { by: ada, ifUpdatedAt: current!.updatedAt })
    expect(resolved?.status).toBe("resolved")
  })

  it("uses a transaction for comment events even when Postgres has batch()", async () => {
    trackPostgresTransactionScopes(pglite)
    const database = withBatch()
    const comments = open(database)
    const seen: string[] = []
    const events = createEvents(pglite, createOutbox(pglite))
    installEventListeners({ comment: on("comments.comment", event => { seen.push(event.data.message) }) })
    installEventsSeam(() => events, db => db === database)
    onTestFinished(() => {
      installEventListeners({})
      installHubEventEmitter(undefined)
    })
    const [, thread] = await comments.create({ subject: { kind: "doc", id: "c" }, body: "First", author: ada })
    const [, reply] = await comments.reply(thread!.id, { body: "Second", author: ada })
    expect(seen).toEqual([thread!.messages[0]!.id, reply!.id])
    expect(await events.deliveries({ state: "sent" })).toHaveLength(2)
    await client.exec("ALTER TABLE vitehub_outbox ADD CONSTRAINT reject_new_events CHECK (false) NOT VALID")
    await expect(comments.reply(thread!.id, { body: "Third", author: ada })).rejects.toThrow()
    const [, stored] = await comments.get(thread!.id)
    expect(stored?.messages).toHaveLength(2)
  })

  it("pushes tenant scope into Postgres SQL for knownUsers, knownUsersByIds, and getByAttachment", async () => {
    const store = createCommentsStore(pglite as unknown as CommentsDatabase, tables)
    const key = "comments/pg/shared.png"
    const owned = await store.createThread({
      anchor: { kind: "page" },
      attachments: [key],
      author: { id: "pg-ada", name: "PG Ada" },
      body: "Tenant A",
      id: "pg-msg-a",
      mentions: [],
      now: 100,
      scope: "pg-tenant-a",
      subject: { kind: "page", id: "/" },
      threadId: "pg-thread-a",
    })
    await store.createThread({
      anchor: { kind: "page" },
      attachments: [key],
      author: { id: "pg-bob", name: "PG Ada Other" },
      body: "Tenant B",
      id: "pg-msg-b",
      mentions: [],
      now: 200,
      scope: "pg-tenant-b",
      subject: { kind: "page", id: "/" },
      threadId: "pg-thread-b",
    })
    const tenantA = tenantCommentsStore(store, { tenant: "pg-tenant-a", scope: "site" })
    const checked: string[] = []
    expect(await tenantA.knownUsers("pg ada", 5, async (found) => {
      checked.push(found.id)
      return true
    })).toEqual([{ id: "pg-ada", name: "PG Ada" }])
    expect(checked).toEqual([owned.id])
    expect(await tenantA.knownUsersByIds(["pg-ada", "pg-bob"], async () => true)).toEqual([{ id: "pg-ada", name: "PG Ada" }])
    expect((await tenantA.getByAttachment(key)).threads.map(t => t.id)).toEqual([owned.id])
  })

  it("paginates knownUsers with row-value cursor and clears resolvedBy in deleteUser on Postgres", async () => {
    const store = createCommentsStore(pglite as unknown as CommentsDatabase, tables)
    const created = await store.createThread({
      anchor: { kind: "page" },
      attachments: [],
      author: { id: "pg-lin", name: "PG Lin" },
      body: "Older",
      id: "pg-page-000",
      mentions: [],
      now: 1_000,
      scope: "pg-paging",
      subject: { kind: "page", id: "/" },
      threadId: "pg-page-thread",
    })
    for (let index = 0; index < 205; index++) {
      await store.addMessage(created.id, {
        attachments: [],
        author: { id: "pg-ada-page", name: "PG Ada Page" },
        body: `Reply ${index}`,
        id: `pg-page-${String(index + 1).padStart(3, "0")}`,
        mentions: [],
        now: 2_000 + Math.floor(index / 2),
      })
    }
    expect(await store.knownUsers("pg", 2, async () => true, "pg-paging")).toEqual([
      { id: "pg-ada-page", name: "PG Ada Page" },
      { id: "pg-lin", name: "PG Lin" },
    ])

    const resolver = { id: "pg-resolver", name: "PG Resolver" }
    await store.setStatus(created.id, "resolved", resolver, 10_000)
    expect(await store.deleteUser(resolver.id)).toEqual([created.id])
    expect((await store.getById(created.id))?.resolvedBy).toBeUndefined()
  })
})
