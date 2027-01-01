import { DatabaseSync } from "node:sqlite"

import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { countCommentThreads, createCommentsStore } from "../src/operations-core/store.ts"
import { tenantCommentsStore } from "../src/operations-core/tenant-store.ts"
import { commentsTables } from "../src/tables.ts"
import { ada, anchor, commentsMigration, createComments, createD1LimitedDatabase, grace } from "./harness.ts"

import type { Client } from "@libsql/client"
import type { CommentsDatabase, NewMessage } from "../src/operations-core/store.ts"

beforeEach(() => {
  let now = Date.UTC(2026, 0, 1)
  vi.spyOn(Date, "now").mockImplementation(() => now += 1_000)
})
afterEach(() => vi.restoreAllMocks())

async function countedStore() {
  const client = createClient({ url: ":memory:" })
  await client.executeMultiple(commentsMigration)
  const calls = { count: 0 }
  const counted = new Proxy(client, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key)
      if (typeof value !== "function") return value
      return (...args: unknown[]) => {
        if (key === "execute" || key === "batch") calls.count++
        return Reflect.apply(value, target, args)
      }
    },
  }) satisfies Client
  const db = drizzle({ client: counted }) as unknown as CommentsDatabase
  const store = createCommentsStore(db)
  return { calls, client, db, store }
}

let next = 0
const message = (body: string, author = ada): NewMessage => ({ attachments: [], author, body, id: `message-${++next}`, mentions: [], now: Date.now() })
const thread = (body: string) => ({ ...message(body), anchor, scope: "site", subject: { kind: "page", id: "/" }, threadId: `thread-${++next}` })

it("reads one row for a reply retry and sees edits and deletions", async () => {
  const { calls, client, db } = await countedStore()
  const comments = await createComments({}, db)
  const [, parent] = await comments.create({ page: "/", author: ada, body: "First" })
  const [, reply] = await comments.reply(parent!.id, { author: grace, body: "Sent", requestId: "retry" })
  await comments.reply(parent!.id, { author: ada, body: "Later" })

  calls.count = 0
  const read = vi.spyOn(client, "execute")
  expect(await comments.findReply(parent!.id, "retry")).toEqual([undefined, reply])
  expect(calls.count).toBe(1)
  expect((await read.mock.results[0]!.value).rows).toHaveLength(1)
  read.mockRestore()

  await comments.edit(reply!.id, { body: "Changed" }, { by: grace })
  expect((await comments.findReply(parent!.id, "retry"))[1]?.body).toBe("Changed")
  await comments.removeMessage(reply!.id, { by: grace })
  expect(await comments.findReply(parent!.id, "retry")).toEqual([undefined, null])
  expect((await comments.findReply(parent!.id, ""))[0]?.code).toBe("COMMENTS_INVALID_INPUT")
  expect((await comments.findReply("missing", ""))[0]?.code).toBe("COMMENTS_NOT_FOUND")
})

it("matches both the thread and the tenant when reading one message", async () => {
  const store = createCommentsStore(createD1LimitedDatabase())
  const first = await store.createThread({ ...thread("First"), scope: "a" })
  const other = await store.createThread({ ...thread("Other"), scope: "b" })
  const tenant = tenantCommentsStore(store, { tenant: "a" })
  expect(await tenant.getThreadMessage!(first.id, first.messages[0]!.id)).toEqual({ message: first.messages[0] })
  expect(await tenant.getThreadMessage!(first.id, other.messages[0]!.id)).toEqual({ message: null })
  expect(await tenant.getThreadMessage!(other.id, other.messages[0]!.id)).toBeNull()
})

it("reads threads and their messages in one round trip", async () => {
  const { calls, store } = await countedStore()
  const first = await store.createThread(thread("First"))
  const second = await store.createThread(thread("Second"))
  await store.addMessage(first.id, message("Reply", grace))

  calls.count = 0
  const listed = await store.list({ subject: { kind: "page", id: "/" }, limit: 10 })
  expect(calls.count).toBe(1)
  expect(listed.map(item => item.messages.map(entry => entry.body))).toEqual([["First", "Reply"], ["Second"]])

  calls.count = 0
  expect((await store.getById(second.id))?.messages.map(entry => entry.body)).toEqual(["Second"])
  expect(calls.count).toBe(1)

  calls.count = 0
  expect((await store.getByNumber("site", first.n))?.messages).toHaveLength(2)
  expect(calls.count).toBe(1)

  calls.count = 0
  expect(await store.getById("missing")).toBeNull()
  expect(calls.count).toBe(1)
})

it("loads messages only for the threads inside the limit", async () => {
  const { store } = await countedStore()
  const older = await store.createThread(thread("Older"))
  await store.createThread(thread("Newer"))
  await store.addMessage(older.id, message("Bump", grace))

  const listed = await store.list({ scope: "site", limit: 1 })
  expect(listed.map(item => item.messages.map(entry => entry.body))).toEqual([["Older", "Bump"]])
})

it("removes threads before messages in transactions so an interleaved reply cannot survive", async () => {
  const client = createClient({ url: ":memory:" })
  onTestFinished(() => client.close())
  await client.executeMultiple(commentsMigration)
  const db = new Proxy(drizzle({ client }), { get: (target, key, receiver) => key === "batch" ? undefined : Reflect.get(target, key, receiver) })
  const store = createCommentsStore(db)
  const first = await store.createThread(thread("Delete this"))
  const other = await store.createThread({ ...thread("Keep this"), scope: "other" })
  await client.execute(`CREATE TRIGGER interleaved_reply AFTER DELETE ON vitehub_comment_messages BEGIN
      INSERT INTO vitehub_comment_messages (id, thread_id, body, author_id, mentions, attachments, created_at)
      SELECT 'racing-reply', OLD.thread_id, 'Concurrent reply', 'grace', '[]', '[]', 1
      FROM vitehub_comment_threads WHERE id = OLD.thread_id;
    END`)
  expect(await store.deleteScope("site")).toEqual([first.id])
  expect((await client.execute({ sql: "SELECT id FROM vitehub_comment_messages WHERE thread_id = ?", args: [first.id] })).rows).toEqual([])
  expect((await store.getById(other.id))?.messages).toHaveLength(1)
  expect((await store.createThread(thread("Next"))).n).toBe(2)
})

it("inserts one thread when two creates with the same requestId race", async () => {
  const { store } = await countedStore()
  const first = { ...thread("First"), requestId: "draft-1" }
  const [a, b] = await Promise.all([store.createThread(first), store.createThread({ ...thread("First"), requestId: "draft-1" })])
  expect(a).toEqual(b)
  expect(await store.list({ limit: 10 })).toHaveLength(1)
  expect((await store.createThread({ ...thread("Other scope"), requestId: "draft-1", scope: "doc:guide" })).id).not.toBe(a.id)
})

it("keeps the agent that resolved a thread until it opens again, and reads resolvers stored without one", async () => {
  const { store } = await countedStore()
  const opened = await store.createThread({ ...thread("Grace asks"), author: grace })
  const claude = { id: "claude", name: "Claude" }

  expect(await store.setStatus(opened.id, "resolved", ada, Date.now(), claude)).toMatchObject({ resolvedBy: ada, resolvedActor: claude })
  const reopened = await store.setStatus(opened.id, "open", ada, Date.now())
  expect(reopened.resolvedBy).toBeUndefined()
  expect(reopened.resolvedActor).toBeUndefined()
  const byHand = await store.setStatus(opened.id, "resolved", grace, Date.now())
  expect(byHand.resolvedBy).toEqual(grace)
  expect(byHand.resolvedActor).toBeUndefined()

  await store.setStatus(opened.id, "resolved", ada, Date.now(), claude)
  expect(await store.deleteUser("ada")).toEqual([opened.id])
  expect(await store.getById(opened.id)).toMatchObject({ status: "resolved", messages: [{ body: "Grace asks" }] })
  expect((await store.getById(opened.id))?.resolvedActor).toBeUndefined()
})

it("deletes the messages of one person and keeps the replies of other people", async () => {
  const { store } = await countedStore()
  const alone = await store.createThread(thread("Only Ada wrote here"))
  const replied = await store.createThread(thread("Ada asks"))
  await store.addMessage(replied.id, message("Grace answers", grace))
  const answered = await store.createThread({ ...thread("Grace asks"), author: grace })
  await store.addMessage(answered.id, message("Ada answers"))
  const unrelated = await store.createThread({ ...thread("Grace only"), author: grace })
  await store.setStatus(unrelated.id, "resolved", ada, Date.now())

  expect((await store.deleteUser("ada")).sort()).toEqual([alone.id, replied.id, answered.id, unrelated.id].sort())

  expect(await store.getById(alone.id)).toBeNull()
  const kept = await store.getById(replied.id)
  expect(kept?.author).toEqual({ id: "ada" })
  expect(kept?.messages.map(entry => entry.body)).toEqual(["Grace answers"])
  expect((await store.getById(answered.id))?.messages.map(entry => entry.body)).toEqual(["Grace asks"])
  const resolved = await store.getById(unrelated.id)
  expect(resolved).toMatchObject({ status: "resolved", messages: [{ body: "Grace only" }] })
  expect(resolved?.resolvedBy).toBeUndefined()
  expect(await store.deleteUser("ada")).toEqual([])
})

describe("on a Database with the D1 limit of 50 bytes per LIKE pattern", () => {
  const end = "4642b2c6-c837-4bc3-a542-852415e0167e/image.png"

  it("finds the threads of a long attachment key, and not those of a key with the same end", async () => {
    const store = createCommentsStore(createD1LimitedDatabase())
    const key = `comments/page/${end}`
    const wanted = await store.createThread({ ...thread("Look"), attachments: [key] })
    await store.createThread({ ...thread("Other"), attachments: [`drops/${end}`] })
    expect((await store.getByAttachment(key)).threads.map(entry => entry.id)).toEqual([wanted.id])
  })

  it("finds a long attachment on the first page despite other uploads with the same filename", async () => {
    const store = createCommentsStore(createD1LimitedDatabase())
    const filename = "monthly-design-review-desktop-dark-mode-screenshot.png"
    const key = `comments/page/wanted/${filename}`
    for (let index = 0; index < 200; index++) {
      await store.createThread({ ...thread("Other"), id: `other-${index}`, attachments: [`comments/page/${index}/${filename}`] })
    }
    const wanted = await store.createThread({ ...thread("Look"), id: "wanted", attachments: [key] })

    const page = await store.getByAttachment(key)
    expect(page.threads.map(entry => entry.id)).toEqual([wanted.id])
    expect(page.cursor).toBeUndefined()
  })

  it("lists the threads that mention a person with a long id, and not those of an id with the same end", async () => {
    const store = createCommentsStore(createD1LimitedDatabase())
    const person = `github:${end}`
    const wanted = await store.createThread({ ...thread("Look, Ada"), mentions: [person] })
    await store.createThread({ ...thread("Look, other"), mentions: [`gitlab:${end}`] })
    await store.createThread({ ...thread("Look, alias"), mentions: [`alias:"${person}`] })
    expect((await store.list({ mentions: true, userId: person })).map(entry => entry.id)).toEqual([wanted.id])
  })

  it("finds people by a search longer than a LIKE pattern", async () => {
    const store = createCommentsStore(createD1LimitedDatabase())
    const name = `Ada ${"Lovelace ".repeat(6)}of Ockham`
    await store.createThread({ ...thread("Look"), author: { id: "ada", name } })
    expect(await store.knownUsers(name.toUpperCase(), 1, async () => true)).toEqual([{ id: "ada", name }])
  })

  it("deletes a person with a long id who resolved a thread", async () => {
    const store = createCommentsStore(createD1LimitedDatabase())
    const person = { id: `github:${end}`, name: "Ada" }
    const opened = await store.createThread({ ...thread("Grace asks"), author: grace })
    await store.setStatus(opened.id, "resolved", person, Date.now())
    expect(await store.deleteUser(person.id)).toEqual([opened.id])
    expect((await store.getById(opened.id))?.resolvedBy).toBeUndefined()
  })
})

it("checks for surviving replies and the current resolver after locking the thread", async () => {
  const client = createClient({ url: ":memory:" })
  onTestFinished(() => client.close())
  await client.executeMultiple(commentsMigration)
  const store = createCommentsStore(drizzle({ client }))
  const opened = await store.createThread(thread("Ada asks"))
  await store.setStatus(opened.id, "resolved", ada, Date.now())
  await client.execute(`CREATE TRIGGER reply_before_thread_lock BEFORE UPDATE OF id ON vitehub_comment_threads BEGIN
      INSERT INTO vitehub_comment_messages (id, thread_id, body, author_id, mentions, attachments, created_at)
      VALUES ('racing-reply', OLD.id, 'Grace answers', 'grace', '[]', '[]', 1);
      UPDATE vitehub_comment_threads SET resolved_by = '{"id":"grace"}' WHERE id = OLD.id;
    END`)

  await expect(store.deleteUser("ada")).resolves.toEqual([opened.id])
  expect(await store.getById(opened.id)).toMatchObject({ resolvedBy: { id: "grace" }, messages: [{ body: "Grace answers" }] })
})

describe.each(["batch", "statements"] as const)("people search with %s reads", (driver) => {
  async function peopleStore() {
    const client = createClient({ url: ":memory:" })
    await client.executeMultiple(commentsMigration)
    const calls = { count: 0 }
    const limits = { threadsPerMessageRead: Number.POSITIVE_INFINITY }
    const ids: string[] = []
    const statementsOf = (key: string | symbol, args: unknown[]) => (key === "batch" ? args[0] : [args[0]]) as { sql: string, args?: unknown[] }[]
    const counted = new Proxy(client, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key)
        if (typeof value !== "function") return value
        return (...args: unknown[]) => {
          if (key === "execute" || key === "batch") {
            calls.count++
            const tooLarge = statementsOf(key, args).some(statement => /from "vitehub_comment_messages" where/.test(statement.sql)
              && (statement.args ?? []).filter(arg => typeof arg === "string" && ids.includes(arg)).length > limits.threadsPerMessageRead)
            if (tooLarge) return Promise.reject(new Error("D1_ERROR: the result is too large"))
          }
          return Reflect.apply(value, target, args)
        }
      },
    }) satisfies Client
    const database = drizzle({ client: counted })
    const db = driver === "batch" ? database : new Proxy(database, { get: (target, key, receiver) => key === "batch" ? undefined : Reflect.get(target, key, receiver) })
    const store = createCommentsStore(db as unknown as CommentsDatabase)
    const lin = { id: "lin", name: "Lin" }
    for (let index = 0; index < 60; index++) {
      const created = await store.createThread({ ...thread(`Thread ${index}`), author: { ...ada, name: `Ada ${index}` } })
      ids.push(created.id)
      if (index === 2) await store.addMessage(created.id, message("Reply", grace))
      if (index % 2) await store.addMessage(created.id, message("Reply", lin))
    }
    return { calls, client, ids, limits, store }
  }

  async function deleteThread(client: Client, id: string) {
    await client.execute({ sql: "DELETE FROM vitehub_comment_messages WHERE thread_id = ?", args: [id] })
    await client.execute({ sql: "DELETE FROM vitehub_comment_threads WHERE id = ?", args: [id] })
  }

  it("finds the newest readable name of each person, checks a denied thread once, and reads candidate threads together", async () => {
    const { calls, client, ids, store } = await peopleStore()
    onTestFinished(() => client.close())
    const checked: string[] = []
    const evenThreads = async (found: { id: string }) => {
      checked.push(found.id)
      return ids.indexOf(found.id) % 2 === 0
    }
    const checkedAgain = () => checked.filter((id, index) => checked.indexOf(id) !== index)
    calls.count = 0
    expect(await store.knownUsers("", 16, evenThreads)).toEqual([{ id: "ada", name: "Ada 58" }, { id: "grace", name: "Grace" }])
    expect(checkedAgain().every(id => ids.indexOf(id) % 2 === 0 && checked.filter(other => other === id).length === 2)).toBe(true)
    expect(calls.count).toBeLessThanOrEqual(driver === "batch" ? 9 : 16)

    checked.length = 0
    calls.count = 0
    expect(await store.knownUsersByIds(["lin", "grace", "ada"], evenThreads)).toEqual([{ id: "ada", name: "Ada 58" }, { id: "grace", name: "Grace" }])
    expect(checkedAgain().every(id => ids.indexOf(id) % 2 === 0 && checked.filter(other => other === id).length === 2)).toBe(true)
    expect(calls.count).toBeLessThanOrEqual(driver === "batch" ? 8 : 15)
  })

  it("reads one thread when the newest candidate is readable", async () => {
    const { calls, client, store } = await peopleStore()
    onTestFinished(() => client.close())
    calls.count = 0
    expect(await store.knownUsers("ada", 1, async () => true)).toEqual([{ id: "ada", name: "Ada 59" }])
    expect(calls.count).toBe(driver === "batch" ? 2 : 3)
  })

  it("skips a candidate thread that is deleted during the search", async () => {
    const { client, ids, store } = await peopleStore()
    onTestFinished(() => client.close())
    const deleted = ids[58]!
    const readable = async (found: { id: string }) => {
      if (found.id === ids[59]) {
        await deleteThread(client, deleted)
        return false
      }
      return true
    }
    expect(await store.knownUsers("ada", 1, readable)).toEqual([{ id: "ada", name: "Ada 57" }])
  })

  it.each(["knownUsers", "knownUsersByIds"] as const)("%s skips a thread that was read with an earlier one and deleted before its check ends", async (lookup) => {
    const { client, ids, store } = await peopleStore()
    onTestFinished(() => client.close())
    const readable = async (found: { id: string }) => {
      if (found.id === ids[59]) return false
      if (found.id === ids[58]) {
        await deleteThread(client, ids[57]!)
        return false
      }
      return true
    }
    const found = lookup === "knownUsers" ? await store.knownUsers("ada", 1, readable) : await store.knownUsersByIds(["ada"], readable)
    expect(found).toEqual([{ id: "ada", name: "Ada 56" }])
  })

  it.each(["knownUsers", "knownUsersByIds"] as const)("%s reads one thread at a time when a read of several threads is too large", async (lookup) => {
    const { client, ids, limits, store } = await peopleStore()
    onTestFinished(() => client.close())
    limits.threadsPerMessageRead = 1
    const checked: string[] = []
    const readable = async (found: { id: string }) => {
      checked.push(found.id)
      return found.id !== ids[59] && found.id !== ids[58]
    }
    const found = lookup === "knownUsers" ? await store.knownUsers("ada", 1, readable) : await store.knownUsersByIds(["ada"], readable)
    expect(found).toEqual([{ id: "ada", name: "Ada 57" }])
    expect(checked.slice(0, 3)).toEqual([ids[59], ids[58], ids[57]])
  })
})

it("keeps the client, the model and the session link of the agent that replies", async () => {
  const { store } = await countedStore()
  const actor = { id: "claude-code", model: "claude-opus-5-5", name: "Claude Code", url: "https://claude.ai/code/session-1", via: "Executor" }
  const started = await store.createThread(thread("First"))
  const reply = await store.addMessage(started.id, { ...message("Reply"), actor })
  expect(reply.messages.at(-1)?.actor).toEqual(actor)
  expect((await store.getById(started.id))?.messages.at(-1)?.actor).toEqual(actor)
})

it("counts only the requested subjects and scopes, without fetching replies or counting the same id twice", async () => {
  const { db, calls, store } = await countedStore()
  const first = await store.createThread(thread("First"))
  await store.addMessage(first.id, message("Reply"))
  await store.createThread({ ...thread("Second"), scope: "other" })
  const resolved = await store.createThread(thread("Resolved"))
  await store.setStatus(resolved.id, "resolved", ada, Date.now())
  await store.createThread({ ...thread("Other kind"), subject: { kind: "image", id: "/" } })
  calls.count = 0
  const ids = ["/", ...Array.from({ length: 100 }, (_, i) => String(i)), "/"]
  expect(await countCommentThreads(db, { ids, kinds: ["page"], status: "open" })).toEqual(new Map([["/", 2]]))
  expect(calls.count).toBe(2)
  expect(await countCommentThreads(db, { ids: ["/"], kinds: ["page"], scope: "site", status: "open" })).toEqual(new Map([["/", 1]]))
  const kinds = ["page", ...Array.from({ length: 50 }, (_, i) => String(i)), "image", "page"]
  expect(await countCommentThreads(db, { ids, kinds, status: "open" })).toEqual(new Map([["/", 3]]))
  expect(await countCommentThreads(db, { ids: [], kinds: ["page"] })).toEqual(new Map())
})

it("loads threads by ids in chunks without hitting D1 parameter limits, and isolates tenants", async () => {
  const { calls, store } = await countedStore()
  const createdIds: string[] = []
  for (let index = 0; index < 105; index++) {
    const created = await store.createThread({ ...thread(`Bulk ${index}`), scope: index < 100 ? "tenant-a" : "tenant-b" })
    createdIds.push(created.id)
  }

  calls.count = 0
  expect(await store.getByIds([])).toEqual([])
  expect(calls.count).toBe(0)

  calls.count = 0
  const loaded = await store.getByIds([...createdIds, createdIds[0]!, "missing-id"])
  expect(loaded).toHaveLength(105)
  expect(new Set(loaded.map(item => item.id))).toEqual(new Set(createdIds))
  expect(calls.count).toBe(2)

  const tenant = tenantCommentsStore(store, { tenant: "tenant-a", scope: "site" })
  const owned = await tenant.getByIds(createdIds)
  expect(owned).toHaveLength(100)
  expect(owned.every(item => item.scope === "site")).toBe(true)
})

it("batches thread reads in getByAttachment while keeping candidate order", async () => {
  const { calls, store } = await countedStore()
  const key = "comments/batch/diagram.png"
  const expected: string[] = []
  for (let index = 0; index < 30; index++) {
    const created = await store.createThread({
      ...thread(`Shot ${index}`),
      id: `msg-${String(index).padStart(3, "0")}`,
      attachments: [key],
    })
    expected.push(created.id)
  }

  calls.count = 0
  const page = await store.getByAttachment(key)
  expect(page.threads.map(entry => entry.id)).toEqual(expected)
  expect(calls.count).toBe(2)
})

it("uses composite indexes without temporary sorting on hot SQLite list, user, and deleteUser queries", () => {
  const sqlite = new DatabaseSync(":memory:")
  onTestFinished(() => sqlite.close())
  for (const statement of commentsTables) sqlite.exec(statement)
  const plan = (query: string, ...params: string[]) => (sqlite.prepare(`EXPLAIN QUERY PLAN ${query}`).all(...params) as Array<{ detail: string }>).map(row => row.detail)

  const allPlan = plan("SELECT * FROM vitehub_comment_threads ORDER BY updated_at DESC, id DESC LIMIT 50")
  expect(allPlan.join(" | ")).toContain("vitehub_comment_threads_updated")
  expect(allPlan.join(" | ")).not.toContain("TEMP B-TREE")

  const scopePlan = plan("SELECT * FROM vitehub_comment_threads WHERE scope = ? ORDER BY updated_at DESC, id DESC LIMIT 50", "site")
  expect(scopePlan.join(" | ")).toContain("vitehub_comment_threads_scope_updated")
  expect(scopePlan.join(" | ")).not.toContain("TEMP B-TREE")

  const subjectPlan = plan("SELECT * FROM vitehub_comment_threads WHERE subject_kind = ? AND subject_id = ? ORDER BY updated_at DESC, id DESC LIMIT 50", "page", "/")
  expect(subjectPlan.join(" | ")).toContain("vitehub_comment_threads_subject_updated")
  expect(subjectPlan.join(" | ")).not.toContain("TEMP B-TREE")

  const scopeSubjectPlan = plan("SELECT * FROM vitehub_comment_threads WHERE scope = ? AND subject_kind = ? AND subject_id = ? ORDER BY updated_at DESC, id DESC LIMIT 50", "tenant-a", "page", "/")
  expect(scopeSubjectPlan.join(" | ")).toContain("vitehub_comment_threads_scope_subject_updated")
  expect(scopeSubjectPlan.join(" | ")).not.toContain("TEMP B-TREE")

  const scopedAuthorsPlan = plan("SELECT m.created_at, m.id, m.author_id, m.thread_id FROM vitehub_comment_messages m INNER JOIN vitehub_comment_threads t ON t.id = m.thread_id WHERE instr(lower(coalesce(m.author_name, m.author_id)), ?) > 0 AND t.scope = ? AND m.author_id NOT LIKE 'guest:%' ORDER BY m.created_at DESC, m.id DESC LIMIT 200", "ada", "tenant-a")
  expect(scopedAuthorsPlan.join(" | ")).not.toContain("SCAN vitehub_comment_messages")
  expect(scopedAuthorsPlan.join(" | ")).toContain("vitehub_comment_messages_thread")

  const scopedAttachmentPlan = plan("SELECT m.id, m.thread_id, m.attachments FROM vitehub_comment_messages m INNER JOIN vitehub_comment_threads t ON t.id = m.thread_id WHERE m.attachments <> '[]' AND instr(m.attachments, ?) > 0 AND t.scope = ? ORDER BY m.id ASC LIMIT 200", '"att/shot.png"', "tenant-a")
  expect(scopedAttachmentPlan.join(" | ")).not.toContain("SCAN vitehub_comment_messages")

  const unscopedAttachmentPlan = plan("SELECT id, thread_id, attachments FROM vitehub_comment_messages WHERE attachments <> '[]' AND instr(attachments, ?) > 0 ORDER BY id ASC LIMIT 200", '"att/shot.png"')
  expect(unscopedAttachmentPlan.join(" | ")).toContain("COVERING INDEX vitehub_comment_messages_attachments")
  expect(unscopedAttachmentPlan.join(" | ")).not.toContain("TEMP B-TREE")

  const unscopedAttachmentCursorPlan = plan("SELECT id, thread_id, attachments FROM vitehub_comment_messages WHERE attachments <> '[]' AND instr(attachments, ?) > 0 AND id > ? ORDER BY id ASC LIMIT 200", '"att/shot.png"', "m-10")
  expect(unscopedAttachmentCursorPlan.join(" | ")).toContain("COVERING INDEX vitehub_comment_messages_attachments")
  expect(unscopedAttachmentCursorPlan.join(" | ")).not.toContain("TEMP B-TREE")

  const minePlan = plan("SELECT * FROM vitehub_comment_threads WHERE author_id IN (?) ORDER BY updated_at DESC, id DESC LIMIT 50", "ada")
  expect(minePlan.join(" | ")).toContain("vitehub_comment_threads_author_updated")
  expect(minePlan.join(" | ")).not.toContain("TEMP B-TREE")

  const authorsPlan = plan("SELECT m.created_at, m.id, m.author_id, m.thread_id FROM vitehub_comment_messages m INNER JOIN vitehub_comment_threads t ON t.id = m.thread_id WHERE m.author_id IN (?) AND m.author_id NOT LIKE 'guest:%' ORDER BY m.created_at DESC, m.id DESC", "ada")
  expect(authorsPlan.join(" | ")).toContain("vitehub_comment_messages_author_created")
  expect(authorsPlan.join(" | ")).not.toContain("TEMP B-TREE")

  const deleteMessagesPlan = plan("SELECT DISTINCT thread_id FROM vitehub_comment_messages WHERE author_id = ?", "ada")
  expect(deleteMessagesPlan.join(" | ")).toContain("vitehub_comment_messages_author_created")

  const deleteThreadsPlan = plan("SELECT id FROM vitehub_comment_threads WHERE author_id = ? AND (author_name IS NOT NULL OR author_image IS NOT NULL)", "ada")
  expect(deleteThreadsPlan.join(" | ")).toContain("vitehub_comment_threads_author_updated")

  const unscopedAuthorsPlan = plan("SELECT m.created_at, m.id, m.author_id, m.author_image, m.author_name, m.thread_id FROM vitehub_comment_messages m INNER JOIN vitehub_comment_threads t ON t.id = m.thread_id WHERE instr(lower(coalesce(m.author_name, m.author_id)), ?) > 0 AND m.author_id NOT LIKE ? ORDER BY m.created_at DESC, m.id DESC LIMIT 200", "ada", "guest:%")
  expect(unscopedAuthorsPlan.join(" | ")).toContain("vitehub_comment_messages_created")
  expect(unscopedAuthorsPlan.join(" | ")).not.toContain("TEMP B-TREE")

  const unscopedAuthorsPage2Plan = plan("SELECT m.created_at, m.id, m.author_id, m.author_image, m.author_name, m.thread_id FROM vitehub_comment_messages m INNER JOIN vitehub_comment_threads t ON t.id = m.thread_id WHERE instr(lower(coalesce(m.author_name, m.author_id)), ?) > 0 AND (m.created_at, m.id) < (?, ?) AND m.author_id NOT LIKE ? ORDER BY m.created_at DESC, m.id DESC LIMIT 200", "ada", "1000", "m-1", "guest:%")
  expect(unscopedAuthorsPage2Plan.join(" | ")).toContain("vitehub_comment_messages_created")
  expect(unscopedAuthorsPage2Plan.join(" | ")).not.toContain("TEMP B-TREE")

  const deleteResolvedByPlan = plan("SELECT id, resolved_by FROM vitehub_comment_threads WHERE resolved_by IS NOT NULL AND instr(resolved_by, ?) > 0", '"ada"')
  expect(deleteResolvedByPlan.join(" | ")).toContain("COVERING INDEX vitehub_comment_threads_resolved_by")
})

it("returns empty knownUsers for guest-only messages and paginates past candidateLimit with row-value keyset cursor", async () => {
  const { store } = await countedStore()
  const guest = { id: "guest:visitor-1", name: "Visitor", guest: true }
  await store.createThread({ ...thread("Guest note"), author: guest })
  expect(await store.knownUsers("", 10, async () => true)).toEqual([])

  const first = await store.createThread({ ...thread("Older author"), id: "m-000", author: { id: "lin", name: "Lin" }, now: 1_000 })
  for (let index = 0; index < 210; index++) {
    await store.addMessage(first.id, {
      attachments: [],
      author: { id: "ada", name: "Ada" },
      body: `Msg ${index}`,
      id: `m-${String(index + 1).padStart(3, "0")}`,
      mentions: [],
      now: 2_000 + Math.floor(index / 2),
    })
  }
  expect(await store.knownUsers("", 2, async () => true)).toEqual([
    { id: "ada", name: "Ada" },
    { id: "lin", name: "Lin" },
  ])
})

it("pushes tenant scope into SQL for knownUsers, knownUsersByIds, and getByAttachment without hydrating other tenants", async () => {
  const { calls, store } = await countedStore()
  const key = "comments/shared/diagram.png"
  const ownedThread = await store.createThread({
    ...thread("Owned note"),
    id: "m-zzz-owned",
    scope: "tenant-a",
    author: { id: "ada", name: "Ada Tenant A" },
    attachments: [key],
  })
  await store.addMessage(ownedThread.id, { ...message("Reply from Grace", { id: "grace", name: "Grace Tenant A" }), id: "m-zzz-reply" })

  for (let index = 0; index < 205; index++) {
    await store.createThread({
      ...thread(`Other ${index}`),
      id: `m-aaa-${String(index).padStart(3, "0")}`,
      scope: "tenant-b",
      author: { id: index === 0 ? "ada" : `other-${index}`, name: `Ada Other ${index}` },
      attachments: [key],
    })
  }

  const tenantA = tenantCommentsStore(store, { tenant: "tenant-a", scope: "site" })

  const checkedUsers: string[] = []
  calls.count = 0
  const foundUsers = await tenantA.knownUsers("ada", 5, async (found) => {
    checkedUsers.push(found.id)
    return true
  })
  expect(foundUsers).toEqual([{ id: "ada", name: "Ada Tenant A" }])
  expect(checkedUsers).toEqual([ownedThread.id])
  expect(calls.count).toBe(2)

  checkedUsers.length = 0
  calls.count = 0
  const foundByIds = await tenantA.knownUsersByIds(["ada", "grace", "other-1"], async (found) => {
    checkedUsers.push(found.id)
    return true
  })
  expect(foundByIds).toEqual([{ id: "grace", name: "Grace Tenant A" }, { id: "ada", name: "Ada Tenant A" }])
  expect(checkedUsers).toEqual([ownedThread.id])
  expect(calls.count).toBe(2)

  calls.count = 0
  const attachmentPage = await tenantA.getByAttachment(key)
  expect(attachmentPage.threads.map(entry => ({ id: entry.id, scope: entry.scope }))).toEqual([{ id: ownedThread.id, scope: "site" }])
  expect(attachmentPage.cursor).toBeUndefined()
  expect(calls.count).toBe(2)

  expect(await store.knownUsers("ada", 5, async () => true, "tenant-a")).toEqual([{ id: "ada", name: "Ada Tenant A" }])
  expect(await store.knownUsersByIds(["ada", "other-1"], async () => true, "tenant-a")).toEqual([{ id: "ada", name: "Ada Tenant A" }])
  expect((await store.getByAttachment(key, undefined, "tenant-a")).threads.map(entry => entry.id)).toEqual([ownedThread.id])
  expect(await tenantA.knownUsers("ada", 5, async () => true, "other-scope")).toEqual([])
  expect(await tenantA.knownUsersByIds(["ada"], async () => true, "other-scope")).toEqual([])
  expect(await tenantA.getByAttachment(key, undefined, "other-scope")).toEqual({ threads: [] })
})
