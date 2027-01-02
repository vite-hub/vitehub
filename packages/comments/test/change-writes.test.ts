import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-sqlite"
import { sqliteTable, text } from "drizzle-orm/sqlite-core"
import { describe, expect, expectTypeOf, it } from "vitest"

import { withSqliteBatch } from "../../database/src/runtime/sqlite-batch.ts"
import { createCommentsStore } from "../src/operations-core/store.ts"
import { tenantCommentsStore } from "../src/operations-core/tenant-store.ts"
import { ada, anchor, commentsMigration, createComments, createDatabase, grace } from "./harness.ts"

import type { Comments, CommentWrites } from "../src/index.ts"
import type { CommentsDatabase } from "../src/operations-core/store.ts"

expectTypeOf<Promise<unknown>[]>().not.toMatchTypeOf<ReturnType<CommentWrites>>()

const history = sqliteTable("history", { kind: text("kind").notNull() })

const line = (kind: string): CommentWrites => (changed, database) => {
  if (database.execute) throw new Error("Expected SQLite")
  return [database.insert(history).select(sql`select ${kind} where ${changed}`)]
}

const broken: CommentWrites = (_changed, database) => {
  if (database.execute) throw new Error("Expected SQLite")
  return [database.insert(history).select(sql`select kind from missing_table`)]
}

async function open() {
  const database = await createDatabase()
  await database.run(sql`create table history (kind text not null)`)
  const actions: string[] = []
  const comments = await createComments({ onAction(event) { actions.push(event.action) } }, database)
  const [, thread] = await comments.create({ page: "/", anchor, body: "First", author: ada })
  const [, reply] = await comments.reply(thread!.id, { author: grace, body: "Reply" })
  const lines = async () => (await database.select().from(history)).map(row => row.kind)
  const read = async () => (await comments.get(thread!.id))[1]
  return { actions, comments, database, lines, read, replyId: reply!.id, threadId: thread!.id }
}

type Opened = Awaited<ReturnType<typeof open>>

const changes: Record<string, { arrange?: (comments: Comments, threadId: string) => Promise<unknown>, change: (opened: Opened, writes: CommentWrites) => Promise<unknown> }> = {
  "edit": { change: ({ comments, replyId }, writes) => comments.edit(replyId, { body: "Edited" }, { by: grace, writes }) },
  "remove": { change: ({ comments, threadId }, writes) => comments.remove(threadId, { by: ada, writes }) },
  "removeMessage": { change: ({ comments, replyId }, writes) => comments.removeMessage(replyId, { by: grace, writes }) },
  "reopen": {
    arrange: (comments, threadId) => comments.resolve(threadId, { by: ada }),
    change: ({ comments, threadId }, writes) => comments.reopen(threadId, { by: ada, writes }),
  },
  "resolve": { change: ({ comments, threadId }, writes) => comments.resolve(threadId, { by: ada, writes }) },
}

describe.each(Object.entries(changes))("the app's writes with %s", (name, { arrange, change }) => {
  async function ready() {
    const opened = await open()
    await arrange?.(opened.comments, opened.threadId)
    opened.actions.length = 0
    return opened
  }

  it("saves them once when the call repeats", async () => {
    const opened = await ready()
    await change(opened, line(name))
    const after = await opened.read()
    await change(opened, line(name))
    expect(await opened.read()).toEqual(after)
    expect(await opened.lines()).toEqual([name])
    expect(opened.actions).toHaveLength(1)
  })

  it("saves them once when two calls run at once", async () => {
    const opened = await ready()
    await Promise.all([change(opened, line(name)), change(opened, line(name))])
    expect(await opened.lines()).toEqual([name])
    expect(opened.actions).toHaveLength(1)
  })

  it("keeps the comment unchanged when they fail", async () => {
    const opened = await ready()
    const before = await opened.read()
    await expect(change(opened, broken)).rejects.toThrow()
    expect(await opened.read()).toEqual(before)
    await change(opened, line(name))
    expect(await opened.lines()).toEqual([name])
    expect(opened.actions).toHaveLength(1)
  })
})

it("saves nothing when the thread changed since it was read", async () => {
  const { comments, lines, threadId } = await open()
  const [error] = await comments.resolve(threadId, { by: ada, ifUpdatedAt: 1, writes: line("resolve") })
  expect(error?.code).toBe("COMMENTS_THREAD_CHANGED")
  expect(await lines()).toEqual([])
})

it("counts new mentions as an edit", async () => {
  const { database, lines, replyId, threadId } = await open()
  const store = createCommentsStore(database)
  await store.editMessage(threadId, replyId, { body: "Reply", mentions: ["ada"], now: Date.now() }, line("edit"))
  expect(await lines()).toEqual(["edit"])
})

it("passes them to the thread removal when the first message goes", async () => {
  const { comments, lines, read } = await open()
  const first = (await read())!.messages[0]!.id
  await comments.removeMessage(first, { by: ada, writes: line("remove") })
  expect(await read()).toBeUndefined()
  expect(await lines()).toEqual(["remove"])
})

it("saves nothing when the owner no longer owns every message", async () => {
  const { database, lines, threadId } = await open()
  expect(await createCommentsStore(database).deleteThread(threadId, "ada", line("remove"))).toBe(false)
  expect(await lines()).toEqual([])
})

it("saves them through a tenant store, and not for the thread of another tenant", async () => {
  const database: CommentsDatabase = await createDatabase()
  await database.run(sql`create table history (kind text not null)`)
  const store = createCommentsStore(database)
  const mine = tenantCommentsStore(store, { tenant: "mine" })
  const other = tenantCommentsStore(store, { tenant: "other" })
  await mine.createThread({ anchor, attachments: [], author: ada, body: "First", id: "message", mentions: [], now: 1, scope: "site", subject: { id: "/", kind: "page" }, threadId: "thread" })
  await expect(other.setStatus("thread", "resolved", ada, 2, undefined, undefined, line("other"))).rejects.toThrow()
  expect(await other.deleteThread("thread", undefined, line("other"))).toBe(false)
  await mine.editMessage("thread", "message", { body: "Edited", mentions: [], now: 3 }, line("edit"))
  await mine.setStatus("thread", "resolved", ada, 4, undefined, undefined, line("resolve"))
  await mine.deleteThread("thread", undefined, line("remove"))
  expect((await database.select().from(history)).map(row => row.kind)).toEqual(["edit", "resolve", "remove"])
})

it("acknowledges a new reply on a resolved thread once", async () => {
  const { actions, comments, lines, threadId } = await open()
  await comments.resolve(threadId, { by: ada })
  const [, reply] = await comments.reply(threadId, { body: "Follow-up", author: grace }, { allowResolved: true })
  actions.length = 0
  const options = { by: ada, writes: line("resolve") }
  const [, acknowledged] = await comments.resolve(threadId, options)
  expect(acknowledged!.resolvedAt).toBeGreaterThanOrEqual(reply!.createdAt)
  const [, repeated] = await comments.resolve(threadId, options)
  expect(repeated).toEqual(acknowledged)
  expect(await lines()).toEqual(["resolve"])
  expect(actions).toEqual(["thread.resolved"])
})

it("keeps the first resolver when the version matches and the status is unchanged", async () => {
  const { comments, lines, threadId } = await open()
  const [, resolved] = await comments.resolve(threadId, { by: ada, writes: line("resolve") })
  const [error, repeated] = await comments.resolve(threadId, { by: grace, ifUpdatedAt: resolved!.updatedAt, writes: line("resolve") })
  expect(error).toBeUndefined()
  expect(repeated).toEqual(resolved)
  expect(await lines()).toEqual(["resolve"])
})

it("rejects app writes before a driver without write groups can save a partial change", async () => {
  const { database, lines, read, replyId, threadId } = await open()
  const before = await read()
  const store = createCommentsStore(new Proxy(database, {
    get: (target, key, receiver) => key === "batch" || key === "transaction" ? undefined : Reflect.get(target, key, receiver),
  }))
  await expect(store.deleteMessage(threadId, replyId, Date.now(), line("remove"))).rejects.toMatchObject({ code: "COMMENTS_WRITES_UNSUPPORTED" })
  expect(await read()).toEqual(before)
  expect(await lines()).toEqual([])
})

it("builds writes through a runtime database that forwards method reads", async () => {
  const { database, lines, threadId } = await open()
  const runtime = new Proxy(database, {
    has: () => false,
    get(target, key) {
      const value: unknown = Reflect.get(target, key)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  await createCommentsStore(runtime).setStatus(threadId, "resolved", ada, 2, undefined, undefined, line("resolve"))
  expect(await lines()).toEqual(["resolve"])
})

it("only exposes deferred SQLite builders and rolls back a failed synchronous batch", async () => {
  const database = withSqliteBatch(drizzle(":memory:"))
  database.$client.exec(commentsMigration)
  database.run(sql`create table history (kind text not null)`)
  const comments = await createComments({}, database as unknown as CommentsDatabase)
  const [, thread] = await comments.create({ page: "/", anchor, body: "First", author: ada })
  const writes: CommentWrites = (changed, target) => {
    expect(target).not.toHaveProperty("run")
    return [...line("resolve")(changed, target), ...broken(changed, target)]
  }
  await expect(comments.resolve(thread!.id, { by: ada, writes })).rejects.toThrow(/missing_table/)
  expect(database.select().from(history).all()).toEqual([])
  expect((await comments.get(thread!.id))[1]).toEqual(thread)
})
