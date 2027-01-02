import { canStageHubEvent, emitCommittedHubEvent, emitHubEvent, stageHubEvent } from "@vite-hub/runtime/internal/hub-events"
import { and, asc, count, desc, eq, gt, inArray, is, isNotNull, lt, lte, ne, or, sql } from "drizzle-orm"
import { PgTable } from "drizzle-orm/pg-core"
import * as v from "valibot"
import type { SQL, SQLWrapper } from "drizzle-orm"
import type { LibSQLDatabase } from "drizzle-orm/libsql"

import { commentsErrors } from "../errors.ts"
import { nameSearchTerms } from "../fold-name.ts"
import { guestIdPrefix } from "../identity.ts"
import { commentsErrorDiagnostics } from "./errors.ts"
import { commentCounters, commentMessages, commentThreads } from "./database.ts"
import type { CommentWrites } from "./actions.ts"
import type {
  CommentActor,
  CommentAnchor,
  CommentContext,
  CommentListQuery,
  CommentMessage,
  CommentMetadata,
  CommentStatus,
  CommentSubject,
  CommentThread,
  CommentUser,
} from "./types.ts"

/**
 * The Drizzle database that the store uses. The store calls `select`, `insert`, `update`, and `delete` (with
 * `onConflictDoNothing()` and `returning()`), which SQLite, libSQL, D1, and Postgres Drizzle databases all offer, and
 * groups writes with `batch()` or `transaction()` when the driver has one. The Postgres tables have the same property
 * names, so one set of queries serves every driver.
 */
export type CommentsDatabase = LibSQLDatabase

type ThreadRow = typeof commentThreads.$inferSelect
type MessageRow = typeof commentMessages.$inferSelect

/** The tables to query: the ones of the Database schema, so Postgres uses its own. */
export interface CommentsTables {
  commentThreads: typeof commentThreads
  commentMessages: typeof commentMessages
  commentCounters: typeof commentCounters
}

const chunkSize = 80
const allocationAttempts = 12
export const defaultListLimit = 200
export const maximumListLimit = 500
const candidateLimit = 200

function chunks<T>(items: readonly T[], size = chunkSize): T[][] {
  const result: T[][] = []
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size))
  return result
}

const stringArraySchema = v.array(v.string())
const mentionsSchema = v.union([stringArraySchema, v.object({ mentions: stringArraySchema, mentionNames: v.record(v.string(), v.string()) })])

function encodeMentions({ mentions, mentionNames }: Pick<CommentMessage, "mentions" | "mentionNames">): string {
  return JSON.stringify(mentionNames ? { mentions, mentionNames } : mentions)
}

const commentActorSchema = v.object({
  id: v.string(),
  image: v.optional(v.string()),
  model: v.optional(v.string()),
  name: v.optional(v.string()),
  url: v.optional(v.string()),
  via: v.optional(v.string()),
})

const commentUserSchema = v.object({
  guest: v.optional(v.boolean()),
  id: v.string(),
  image: v.optional(v.string()),
  name: v.optional(v.string()),
})

const commentResolvedBySchema = v.object({
  ...commentUserSchema.entries,
  actor: v.optional(commentActorSchema),
})

const commentAnchorSchema = v.variant("kind", [
  v.object({ kind: v.literal("page") }),
  v.object({
    field: v.optional(v.string()),
    kind: v.literal("element"),
    label: v.optional(v.string()),
    page: v.optional(v.object({ x: v.number(), y: v.number() })),
    selector: v.string(),
    viewport: v.optional(v.object({ width: v.number() })),
    x: v.number(),
    y: v.number(),
  }),
  v.object({
    exact: v.string(),
    kind: v.literal("text"),
    prefix: v.string(),
    selector: v.string(),
    suffix: v.string(),
  }),
  v.object({
    height: v.number(),
    kind: v.literal("area"),
    selector: v.string(),
    width: v.number(),
    x: v.number(),
    y: v.number(),
  }),
  v.object({
    height: v.optional(v.number()),
    imageKey: v.optional(v.string()),
    kind: v.literal("image"),
    selector: v.string(),
    width: v.optional(v.number()),
    x: v.number(),
    y: v.number(),
  }),
])

const commentMetadataSchema = v.record(v.string(), v.nullable(v.union([v.string(), v.number(), v.boolean()])))

const commentContextSchema = v.object({
  build: v.optional(v.object({
    branch: v.optional(v.string()),
    commit: v.optional(v.string()),
    pullRequest: v.optional(v.number()),
    repository: v.optional(v.string()),
  })),
  components: v.optional(v.array(v.object({
    files: v.optional(v.array(v.string())),
    name: v.string(),
  }))),
  element: v.optional(v.object({
    classes: v.optional(v.array(v.string())),
    id: v.optional(v.string()),
    name: v.optional(v.string()),
    role: v.optional(v.string()),
    tag: v.string(),
    testId: v.optional(v.string()),
  })),
  environment: v.optional(v.object({
    colorScheme: v.optional(v.picklist(["light", "dark"])),
    devicePixelRatio: v.number(),
    language: v.optional(v.string()),
    timeZone: v.optional(v.string()),
    userAgent: v.string(),
    viewport: v.object({ height: v.number(), width: v.number() }),
  })),
  route: v.optional(v.string()),
  title: v.optional(v.string()),
  url: v.string(),
})

function parseJson<T>(value: string | null, schema: v.GenericSchema<unknown, T>, fallback: T): T {
  if (!value) return fallback
  try {
    const raw: unknown = JSON.parse(value)
    const parsed = v.safeParse(schema, raw)
    return parsed.success ? parsed.output : fallback
  }
  catch {
    return fallback
  }
}


function user(id: string, name: string | null, image: string | null): CommentUser {
  return { id, ...(name ? { name } : {}), ...(image ? { image } : {}), ...(id.startsWith(guestIdPrefix) ? { guest: true } : {}) }
}

function messageOf(row: MessageRow): CommentMessage {
  const recipients = parseJson(row.mentions, mentionsSchema, [])
  const actor = parseJson<CommentActor | undefined>(row.actor, commentActorSchema, undefined)
  return {
    attachments: parseJson<string[]>(row.attachments, stringArraySchema, []),
    author: user(row.authorId, row.authorName, row.authorImage),
    body: row.body,
    createdAt: row.createdAt,
    id: row.id,
    ...(Array.isArray(recipients) ? { mentions: recipients } : recipients),
    threadId: row.threadId,
    ...(actor ? { actor } : {}),
    ...(row.editedAt === null ? {} : { editedAt: row.editedAt }),
  }
}

function groupMessages(byThread: Map<string, CommentMessage[]>, rows: MessageRow[]): void {
  for (const row of rows) {
    const message = messageOf(row)
    const group = byThread.get(row.threadId)
    if (group) group.push(message)
    else byThread.set(row.threadId, [message])
  }
}

function resolver(json: string | null): Pick<CommentThread, "resolvedBy" | "resolvedActor"> {
  const found = parseJson<(CommentUser & { actor?: CommentActor }) | undefined>(json, commentResolvedBySchema, undefined)
  if (!found) return {}
  const { actor, ...by } = found
  return { resolvedBy: by, ...(actor ? { resolvedActor: actor } : {}) }
}

function threadOf(row: ThreadRow, messages: CommentMessage[]): CommentThread {
  const actor = parseJson<CommentActor | undefined>(row.actor, commentActorSchema, undefined)
  const metadata = parseJson<CommentMetadata | undefined>(row.metadata, commentMetadataSchema, undefined)
  const context = parseJson<CommentContext | undefined>(row.context, commentContextSchema, undefined)
  return {
    anchor: parseJson<CommentAnchor>(row.anchor, commentAnchorSchema, { kind: "page" }),
    author: user(row.authorId, row.authorName, row.authorImage),
    createdAt: row.createdAt,
    id: row.id,
    messages,
    n: row.n,
    scope: row.scope,
    status: row.status,
    subject: { id: row.subjectId, kind: row.subjectKind },
    updatedAt: row.updatedAt,
    ...(actor ? { actor } : {}),
    ...resolver(row.resolvedBy),
    ...(row.resolvedAt === null ? {} : { resolvedAt: row.resolvedAt }),
    ...(metadata ? { metadata } : {}),
    ...(context ? { context } : {}),
    ...(row.revision === null ? {} : { revision: row.revision }),
    ...(row.requestId === null ? {} : { requestId: row.requestId }),
  }
}

const uniqueCodes = new Set(["23505", "SQLITE_CONSTRAINT_PRIMARYKEY", "SQLITE_CONSTRAINT_UNIQUE"])
const uniqueMessage = /UNIQUE constraint failed|duplicate key value violates unique constraint/i

function isUniqueViolation(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current && depth < 5; depth++) {
    const code = Reflect.get(Object(current), "code")
    if (typeof code === "string" && uniqueCodes.has(code)) return true
    const cause = Reflect.get(Object(current), "cause")
    if (!cause) return uniqueMessage.test(String(Reflect.get(Object(current), "message") ?? ""))
    current = cause
  }
  return false
}

interface CommentEvent {
  thread: string
  message: string
  written?: (results: unknown[]) => boolean
}

export interface NewMessage extends Pick<CommentMessage, "mentions" | "mentionNames"> {
  actor?: CommentActor
  attachments: string[]
  author: CommentUser
  body: string
  id: string
  now: number
}

export interface NewThread extends NewMessage {
  anchor: CommentAnchor
  scope: string
  subject: CommentSubject
  threadId: string
  metadata?: CommentMetadata
  context?: CommentContext
  revision?: number
  /** The retry key. A second thread with the same key in the same scope is never inserted. */
  requestId?: string
}

/** What `list` filters by. `userId` is the signed-in user, for `mine` and `mentions`. */
export type StoreListQuery = CommentListQuery & { userId?: string, authorIds?: string[], scope?: string }

export interface CommentsStore {
  /** Newest first: by `updatedAt`, then `id`. `before` continues after the last thread of an earlier page. */
  list: (query: StoreListQuery) => Promise<CommentThread[]>
  getById: (id: string) => Promise<CommentThread | null>
  /** The threads with these ids, in no particular order. Missing ids are omitted. */
  getByIds: (ids: readonly string[]) => Promise<CommentThread[]>
  getByNumber: (scope: string, n: number) => Promise<CommentThread | null>
  /** The thread that a `createThread` with this `requestId` stored in the scope. */
  getByRequestId: (scope: string, requestId: string) => Promise<CommentThread | null>
  /** A missing thread returns null. A thread without this message returns { message: null }. */
  getThreadMessage?: (threadId: string, messageId: string, scope?: string) => Promise<{ message: CommentMessage | null } | null>
  /** The thread that holds a message. */
  getByMessage: (messageId: string) => Promise<CommentThread | null>
  /** Threads listing `key` in a page of matching messages. `cursor` continues after those candidates. */
  getByAttachment: (key: string, cursor?: string, scope?: string) => Promise<{ threads: CommentThread[], cursor?: string }>
  /**
   * Inserts the thread and its first message together, with the next number of its scope. Several creators at once each
   * get their own number, and a number is never handed out twice. With `requestId`, a thread of the scope that already
   * has that key comes back instead, and nothing is inserted.
   */
  createThread: (input: NewThread) => Promise<CommentThread>
  /**
   * Adds a message. A resolved thread takes it only with `allowResolved`; otherwise it fails with `COMMENTS_R0016`,
   * checked in the same statement as the insert. With `scope`, a thread outside that scope is not found.
   * A message id that is already stored fails with `COMMENTS_R0022`.
   */
  addMessage: (threadId: string, input: NewMessage, options?: { allowResolved?: boolean, scope?: string }) => Promise<CommentThread>
  editMessage: (threadId: string, messageId: string, input: Pick<NewMessage, "body" | "mentions" | "mentionNames" | "now">, writes?: CommentWrites, outcome?: { changed: boolean }) => Promise<CommentThread>
  deleteMessage: (threadId: string, messageId: string, now: number, writes?: CommentWrites, outcome?: { changed: boolean }) => Promise<CommentThread>
  /** With `ownerId`, delete only if every message still belongs to that owner at mutation time. */
  deleteThread: (threadId: string, ownerId?: string, writes?: CommentWrites, outcome?: { changed: boolean }) => Promise<boolean>
  /** `actor`: the agent that resolves it for `by`. Reopening clears both. */
  setStatus: (threadId: string, status: CommentStatus, by: CommentUser, now: number, actor?: CommentActor, ifUpdatedAt?: number, writes?: CommentWrites, outcome?: { changed: boolean }) => Promise<CommentThread>
  /** Deletes every thread of a scope with its messages, and returns their ids. Numbers of the scope are never reused. */
  deleteScope: (scope: string) => Promise<string[]>
  /**
   * Deletes the messages of one person. A thread with no message left goes too. A thread that they started keeps the
   * replies of other people, without the person's name and image, and a thread that they resolved forgets who resolved
   * it. Returns the ids of the threads that changed or went.
   */
  deleteUser: (userId: string) => Promise<string[]>
  /**
   * The people that wrote in a thread, for a store without an Auth adapter. Only authors of threads that `canRead`
   * accepts count, and a message without a thread never shows.
   */
  knownUsers: (query: string, limit: number, canRead: (thread: CommentThread) => Promise<boolean>, scope?: string) => Promise<CommentUser[]>
  knownUsersByIds: (ids: readonly string[], canRead: (thread: CommentThread) => Promise<boolean>, scope?: string) => Promise<CommentUser[]>
}

/**
 * Count threads by subject id across the requested kinds without loading messages.
 * Call on the server with subjects the reader can access. Counts span scopes unless a scope is supplied.
 */
export async function countCommentThreads(db: Pick<CommentsDatabase, "select">, query: {
  ids: readonly string[]
  kinds: readonly string[]
  status?: CommentStatus
  scope?: string
}, threads = commentThreads): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  const ids = [...new Set(query.ids)]
  for (const kinds of chunks([...new Set(query.kinds)], chunkSize / 2)) {
    for (const part of chunks(ids, chunkSize - kinds.length)) {
      const rows = await db.select({ id: threads.subjectId, total: count() }).from(threads).where(and(
        inArray(threads.subjectKind, kinds),
        inArray(threads.subjectId, part),
        query.status && eq(threads.status, query.status),
        query.scope === undefined ? undefined : eq(threads.scope, query.scope),
      )).groupBy(threads.subjectId)
      for (const row of rows) counts.set(row.id, (counts.get(row.id) ?? 0) + row.total)
    }
  }
  return counts
}

export function createCommentsStore(database: CommentsDatabase, tables: CommentsTables = { commentCounters, commentMessages, commentThreads }): CommentsStore {
  const { commentCounters: counters, commentMessages: messages, commentThreads: threads } = tables
  const db = database
  const postgres = is(messages, PgTable)

  function contains(text: SQLWrapper, value: string) {
    return postgres ? sql`strpos(${text}, ${value}) > 0` : sql`instr(${text}, ${value}) > 0`
  }

  function containsQuotedString(column: SQLWrapper, value: string) {
    return contains(column, JSON.stringify(value))
  }

  function mentionsUser(column: SQLWrapper, value: string) {
    return postgres
      ? sql`coalesce(${column}::jsonb -> 'mentions', ${column}::jsonb) @> jsonb_build_array(${value}::text)`
      : sql`exists (select 1 from json_each(coalesce(json_extract(${column}, '$.mentions'), ${column})) where json_each.value = ${value})`
  }

  async function attach(rows: ThreadRow[]): Promise<CommentThread[]> {
    const ids = rows.map(row => row.id)
    const byThread = new Map<string, CommentMessage[]>()
    for (const part of chunks(ids)) {
      const found = await db.select().from(messages).where(inArray(messages.threadId, part)).orderBy(asc(messages.createdAt), asc(messages.id))
      groupMessages(byThread, found)
    }
    return rows.map(row => threadOf(row, byThread.get(row.id) ?? []))
  }

  /**
   * The threads that match, newest activity first, with their messages. On libSQL and D1 one batch reads both, so a
   * read costs one round trip: both statements select the same threads, because the order ends on the unique id and a
   * batch reads one snapshot.
   */
  async function read(where: SQL | undefined, limit: number): Promise<CommentThread[]> {
    const order = [desc(threads.updatedAt), desc(threads.id)]
    const batch = Reflect.get(Object(db), "batch")
    if (typeof batch !== "function") return attach(await db.select().from(threads).where(where).orderBy(...order).limit(limit))
    // SAFETY: a batch answers each select with its rows, in order.
    const [rows, messageRows] = await Reflect.apply(batch, db, [[
      db.select().from(threads).where(where).orderBy(...order).limit(limit),
      db.select().from(messages)
        .where(inArray(messages.threadId, db.select({ id: threads.id }).from(threads).where(where).orderBy(...order).limit(limit)))
        .orderBy(asc(messages.createdAt), asc(messages.id)),
    ]]) as [ThreadRow[], MessageRow[]]
    const byThread = new Map<string, CommentMessage[]>()
    groupMessages(byThread, messageRows)
    return rows.map(row => threadOf(row, byThread.get(row.id) ?? []))
  }

  async function find(id: string, scope?: string): Promise<CommentThread | null> {
    return (await read(and(eq(threads.id, id), scope === undefined ? undefined : eq(threads.scope, scope)), 1))[0] ?? null
  }

  async function findMany(ids: readonly string[]): Promise<CommentThread[]> {
    const unique = [...new Set(ids)]
    if (!unique.length) return []
    const found: CommentThread[] = []
    for (const part of chunks(unique)) {
      found.push(...await read(inArray(threads.id, part), part.length))
    }
    return found
  }

  async function one(id: string, scope?: string): Promise<CommentThread> {
    const found = await find(id, scope)
    if (!found) throw commentsErrorDiagnostics.COMMENTS_R0002({ id })
    return found
  }

  // SAFETY: Drizzle's libSQL, D1, and Postgres databases have these methods. The store passes the builders it made.
  const driver = db as unknown as {
    batch?: (statements: unknown[]) => Promise<unknown[]>
    transaction?: <Result>(run: (target: CommentsDatabase) => Promise<Result>) => Promise<Result>
  }
  /**
   * Whether the driver can run several writes as one unit: `batch()` on libSQL and D1, a transaction on Postgres. Read
   * on use: a D1 Database connects only when a request brings its binding.
   */
  const groups = () => typeof driver.batch === "function" || typeof driver.transaction === "function"

  /**
   * Runs the writes together where the driver can. Otherwise they run in order, and the caller orders them so that a
   * failure leaves nothing visible. With `event`, the `comments.comment` event of the new message is saved with them: in
   * the SQLite batch when its last statement changed one row, or in the transaction when `written(results)` succeeds.
   * With an external store the event follows the write. A message id identifies one event.
   */
  async function together(build: (target: CommentsDatabase) => PromiseLike<unknown>[], before?: (target: CommentsDatabase) => Promise<void>, event?: CommentEvent): Promise<unknown[]> {
    const data = event ? { thread: event.thread, message: event.message } : { thread: "", message: "" }
    const options = { database: db, key: data.message }
    const emitted = (results: unknown[]) => event !== undefined && (event.written?.(results) ?? true)
    const sameDatabase = event !== undefined && canStageHubEvent("comments.comment", db)
    if (typeof driver.batch === "function" && (!postgres || !sameDatabase)) {
      await before?.(db)
      const staged = sameDatabase ? await stageHubEvent("comments.comment", data, { ...options, ifChanged: true }) : undefined
      const results = await driver.batch([...build(db), ...staged?.statements ?? []])
      if (!staged && emitted(results)) await emitCommittedHubEvent("comments.comment", data, data.message)
      return results
    }
    async function run(target: CommentsDatabase, inTransaction = false) {
      await before?.(target)
      const results: unknown[] = []
      for (const statement of build(target)) results.push(await statement)
      if (inTransaction && sameDatabase && emitted(results)) await emitHubEvent("comments.comment", data, { ...options, transaction: target })
      return results
    }
    const results = typeof driver.transaction === "function" ? await driver.transaction(target => run(target, true)) : await run(db)
    if ((!sameDatabase || typeof driver.transaction !== "function") && emitted(results)) await emitCommittedHubEvent("comments.comment", data, data.message)
    return results
  }

  const newer = (now: number) => sql`case when ${threads.updatedAt} >= ${now} then ${threads.updatedAt} + 1 else ${now} end`

  function touching(target: CommentsDatabase, id: string, now: number, values: Partial<typeof threads.$inferInsert>, only?: SQL) {
    const updatedAt = newer(now)
    return target.update(threads).set({ ...values, updatedAt, ...(values.status === "resolved" ? { resolvedAt: updatedAt } : {}) }).where(and(eq(threads.id, id), only))
  }

  const returnedRow = (result: unknown) => Array.isArray(result) && result.length > 0

  function appWrites(writes: CommentWrites | undefined, changed: SQL, target: CommentsDatabase) {
    if (!writes) return []
    if (postgres) {
      if (!groups()) throw commentsErrors.COMMENTS_WRITES_UNSUPPORTED()
      return writes(changed, target)
    }
    if (typeof driver.batch !== "function") throw commentsErrors.COMMENTS_WRITES_UNSUPPORTED()
    return writes(changed, {
      delete: target.delete.bind(target),
      insert: target.insert.bind(target),
      select: target.select.bind(target),
      update: target.update.bind(target),
    })
  }

  /** A write that changes nothing and holds the thread until the batch or transaction ends, which Postgres needs. */
  const locked = (target: CommentsDatabase, id: string) => target.update(threads).set({ id }).where(eq(threads.id, id))

  function messageRow(threadId: string, input: NewMessage): typeof messages.$inferInsert {
    return {
      actor: input.actor ? JSON.stringify(input.actor) : null,
      attachments: JSON.stringify(input.attachments),
      authorId: input.author.id,
      authorImage: input.author.image ?? null,
      authorName: input.author.name ?? null,
      body: input.body,
      createdAt: input.now,
      editedAt: null,
      id: input.id,
      mentions: encodeMentions(input),
      threadId,
    }
  }

  async function startCounter(scope: string, target: CommentsDatabase = db): Promise<void> {
    const [existing] = await target.select({ next: counters.next }).from(counters).where(eq(counters.scope, scope)).limit(1)
    if (existing) return
    const [top] = await target.select({ highest: sql<number>`coalesce(max(${threads.n}), 0)` }).from(threads).where(eq(threads.scope, scope))
    await target.insert(counters).values({ next: Number(top?.highest ?? 0) + 1, scope }).onConflictDoNothing()
  }

  /** The next number of a scope. The counter only goes up, so a deleted thread never gives its number away. */
  async function claimNumber(scope: string): Promise<number> {
    await startCounter(scope)
    const [claimed] = await db.update(counters).set({ next: sql`${counters.next} + 1` }).where(eq(counters.scope, scope)).returning({ next: counters.next })
    if (!claimed) throw commentsErrorDiagnostics.COMMENTS_R0011()
    return Number(claimed.next) - 1
  }

  function candidateAuthors(where: SQL, scope?: string) {
    return db.select({ createdAt: messages.createdAt, messageId: messages.id, id: messages.authorId, image: messages.authorImage, name: messages.authorName, threadId: messages.threadId })
      .from(messages)
      .innerJoin(threads, eq(threads.id, messages.threadId))
      .where(and(where, scope === undefined ? undefined : eq(threads.scope, scope), sql`${messages.authorId} not like ${`${guestIdPrefix}%`}`))
      .orderBy(desc(messages.createdAt), desc(messages.id))
  }

  type CandidateAuthor = Awaited<ReturnType<typeof candidateAuthors>>[number]

  function candidateThreadAccess(canRead: (thread: CommentThread) => Promise<boolean>) {
    const prefetched = new Map<string, CommentThread | null>()
    const decided = new Map<string, Promise<boolean>>()
    let batchSize = 1
    let batching = true
    async function loadAhead(rows: readonly CandidateAuthor[], index: number, seen: ReadonlyMap<string, CommentUser>): Promise<CommentThread | null> {
      const { threadId } = rows[index]!
      const ids = new Set([threadId])
      for (let ahead = index + 1; ahead < rows.length && ids.size < batchSize; ahead++) {
        const row = rows[ahead]!
        if (!seen.has(row.id) && !decided.has(row.threadId) && !prefetched.has(row.threadId)) ids.add(row.threadId)
      }
      if (batching) batchSize = Math.min(batchSize * 2, chunkSize)
      if (ids.size > 1) {
        const found = await read(inArray(threads.id, [...ids]), ids.size).catch(() => {
          batching = false
          batchSize = 1
        })
        if (found) {
          for (const id of ids) if (id !== threadId) prefetched.set(id, found.find(thread => thread.id === id) ?? null)
          return found.find(thread => thread.id === threadId) ?? null
        }
      }
      return await find(threadId)
    }
    async function decide(rows: readonly CandidateAuthor[], index: number, seen: ReadonlyMap<string, CommentUser>): Promise<boolean> {
      const { threadId } = rows[index]!
      if (!prefetched.has(threadId)) {
        const thread = await loadAhead(rows, index, seen)
        return thread ? await canRead(thread) : false
      }
      const snapshot = prefetched.get(threadId)
      prefetched.delete(threadId)
      if (!snapshot || !(await canRead(snapshot))) return false
      const current = await find(threadId)
      return current ? await canRead(current) : false
    }
    return function readable(rows: readonly CandidateAuthor[], index: number, seen: ReadonlyMap<string, CommentUser>): Promise<boolean> {
      const { threadId } = rows[index]!
      let allowed = decided.get(threadId)
      if (!allowed) {
        allowed = decide(rows, index, seen)
        decided.set(threadId, allowed)
      }
      return allowed
    }
  }

  async function collectKnownUsers(rows: readonly CandidateAuthor[], seen: Map<string, CommentUser>, readable: ReturnType<typeof candidateThreadAccess>, limit = Number.POSITIVE_INFINITY): Promise<void> {
    for (const [index, row] of rows.entries()) {
      if (seen.has(row.id)) continue
      if (await readable(rows, index, seen)) seen.set(row.id, user(row.id, row.name, row.image))
      if (seen.size >= limit) break
    }
  }

  return {
    async list(query) {
      const subject = query.subject ?? (query.page === undefined ? undefined : { id: query.page, kind: "page" })
      const before = query.before
      const where = [
        ...(subject ? [eq(threads.subjectKind, subject.kind), eq(threads.subjectId, subject.id)] : []),
        ...(query.subjectKind === undefined ? [] : [eq(threads.subjectKind, query.subjectKind)]),
        ...(query.scope === undefined ? [] : [eq(threads.scope, query.scope)]),
        ...(query.status ? [eq(threads.status, query.status)] : []),
        ...(query.revision ? [lte(threads.revision, query.revision.lte)] : []),
        ...(query.mine ? [query.userId ? inArray(threads.authorId, [query.userId, ...query.authorIds ?? []]) : sql`1 = 0`] : []),
        ...(query.mentions
          ? [query.userId
              ? sql`exists (select 1 from ${messages} where ${messages.threadId} = ${threads.id} and ${mentionsUser(messages.mentions, query.userId)})`
              : sql`1 = 0`]
          : []),
        ...(before ? [or(lt(threads.updatedAt, before.updatedAt), and(eq(threads.updatedAt, before.updatedAt), lt(threads.id, before.id)))!] : []),
      ]
      const limit = Math.min(Math.max(Math.trunc(query.limit ?? defaultListLimit), 1), maximumListLimit)
      return read(where.length ? and(...where) : undefined, limit)
    },
    getById: find,
    getByIds: findMany,
    async getByNumber(scope, n) {
      return (await read(and(eq(threads.scope, scope), eq(threads.n, n)), 1))[0] ?? null
    },
    async getByRequestId(scope, requestId) {
      return (await read(and(eq(threads.scope, scope), eq(threads.requestId, requestId)), 1))[0] ?? null
    },
    async getThreadMessage(threadId, messageId, scope) {
      const [row] = await db.select({ id: threads.id, message: messages }).from(threads)
        .leftJoin(messages, and(eq(messages.id, messageId), eq(messages.threadId, threads.id)))
        .where(and(eq(threads.id, threadId), scope === undefined ? undefined : eq(threads.scope, scope)))
      return row ? { message: row.message ? messageOf(row.message) : null } : null
    },
    async getByMessage(messageId) {
      const [row] = await db.select({ threadId: messages.threadId }).from(messages).where(eq(messages.id, messageId)).limit(1)
      return row ? find(row.threadId) : null
    },
    async getByAttachment(key, cursor, scope) {
      const selection = { id: messages.id, threadId: messages.threadId, attachments: messages.attachments }
      const base = scope === undefined
        ? db.select(selection).from(messages)
        : db.select(selection).from(messages).innerJoin(threads, eq(threads.id, messages.threadId))
      const rows = await base
        .where(and(
          ne(messages.attachments, "[]"),
          containsQuotedString(messages.attachments, key),
          cursor === undefined ? undefined : gt(messages.id, cursor),
          scope === undefined ? undefined : eq(threads.scope, scope),
        ))
        .orderBy(asc(messages.id)).limit(candidateLimit)
      const ids = [...new Set(rows.filter(row => parseJson<string[]>(row.attachments, stringArraySchema, []).includes(key)).map(row => row.threadId))]
      const byId = new Map((await findMany(ids)).map(thread => [thread.id, thread]))
      return {
        threads: ids.map(id => byId.get(id)).filter(thread => thread !== undefined),
        ...(rows.length === candidateLimit ? { cursor: rows.at(-1)!.id } : {}),
      }
    },
    async createThread(input) {
      const requested = async () => input.requestId === undefined ? undefined : (await read(and(eq(threads.scope, input.scope), eq(threads.requestId, input.requestId)), 1))[0]
      const earlier = await requested()
      if (earlier) return earlier
      const grouped = groups()
      const next = sql`coalesce((select max(${threads.n}) + 2 from ${threads}
        where ${threads.scope} = ${input.scope} and ${threads.n} >= ${counters.next}), ${counters.next} + 1)`
      for (let attempt = 0; attempt < allocationAttempts; attempt++) {
        const n = grouped ? sql<number>`(select ${counters.next} - 1 from ${counters} where ${counters.scope} = ${input.scope})` : await claimNumber(input.scope)
        const thread = {
          actor: input.actor ? JSON.stringify(input.actor) : null,
          anchor: JSON.stringify(input.anchor),
          authorId: input.author.id,
          authorImage: input.author.image ?? null,
          authorName: input.author.name ?? null,
          createdAt: input.now,
          id: input.threadId,
          n,
          resolvedAt: null,
          resolvedBy: null,
          scope: input.scope,
          status: "open" as const,
          subjectId: input.subject.id,
          subjectKind: input.subject.kind,
          metadata: input.metadata ? JSON.stringify(input.metadata) : null,
          context: input.context ? JSON.stringify(input.context) : null,
          revision: input.revision ?? null,
          requestId: input.requestId ?? null,
          updatedAt: input.now,
        }
        try {
          await together(target => [
            ...(grouped ? [target.update(counters).set({ next }).where(eq(counters.scope, input.scope))] : []),
            target.insert(messages).values(messageRow(input.threadId, input)),
            target.insert(threads).values(thread),
          ], grouped ? target => startCounter(input.scope, target) : undefined, { thread: input.threadId, message: input.id })
        }
        catch (error) {
          if (!grouped) await db.delete(messages).where(eq(messages.id, input.id)).catch(() => undefined)
          if (!isUniqueViolation(error)) throw error
          const winner = await requested()
          if (winner) return winner
          continue
        }
        return one(input.threadId)
      }
      throw commentsErrorDiagnostics.COMMENTS_R0011()
    },
    async addMessage(threadId, input, options) {
      const { allowResolved = false, scope } = options ?? {}
      const inScope = scope === undefined ? undefined : eq(threads.scope, scope)
      const [before] = await db.select({ status: threads.status, messageId: messages.id }).from(threads)
        .leftJoin(messages, and(eq(messages.id, input.id), eq(messages.threadId, threads.id)))
        .where(and(eq(threads.id, threadId), inScope))
      if (!before) throw commentsErrorDiagnostics.COMMENTS_R0002({ id: threadId })
      if (before.messageId !== null) throw commentsErrorDiagnostics.COMMENTS_R0022()
      if (before.status === "resolved" && !allowResolved) throw commentsErrorDiagnostics.COMMENTS_R0016()
      const writable = and(inScope, allowResolved ? undefined : eq(threads.status, "open"))
      const written = (results: unknown[]) => Array.isArray(results[1]) && results[1].length > 0
      const results = await together(target => [
        touching(target, threadId, input.now, {}, writable),
        target.insert(messages).select(sql`select
          ${input.id}, ${threadId}, ${input.body}, ${input.author.id}, ${input.author.name ?? null}, ${input.author.image ?? null},
          ${input.actor ? JSON.stringify(input.actor) : null}, ${encodeMentions(input)}, ${JSON.stringify(input.attachments)},
          ${threads.updatedAt}, null
          from ${threads} where ${and(eq(threads.id, threadId), writable)}`).returning({ id: messages.id }),
      ], undefined, { thread: threadId, message: input.id, written }).catch((error: unknown) => {
        throw isUniqueViolation(error) ? commentsErrorDiagnostics.COMMENTS_R0022() : error
      })
      const after = await one(threadId, scope)
      if (!after.messages.some(message => message.id === input.id)) throw commentsErrorDiagnostics.COMMENTS_R0016()
      if (!written(results)) throw commentsErrorDiagnostics.COMMENTS_R0022()
      return after
    },
    async editMessage(threadId, messageId, input, writes, outcome) {
      const found = await one(threadId)
      if (!found.messages.some(message => message.id === messageId)) throw commentsErrorDiagnostics.COMMENTS_R0003({ messageId })
      const message = and(eq(messages.id, messageId), eq(messages.threadId, threadId))
      const mentions = encodeMentions(input)
      const editable = writes ? and(message, or(ne(messages.body, input.body), ne(messages.mentions, mentions))) : message
      const changed = sql`exists (select 1 from ${messages} where ${editable})`
      const mutation = (target: CommentsDatabase) => target.update(messages).set({ body: input.body, editedAt: input.now, mentions }).where(editable)
      const results = await together(target => [
        ...writes ? [locked(target, threadId)] : [],
        touching(target, threadId, input.now, {}, changed),
        ...appWrites(writes, changed, target),
        writes ? mutation(target).returning({ id: messages.id }) : mutation(target),
      ])
      if (outcome && writes) outcome.changed = returnedRow(results.at(-1))
      const after = await one(threadId)
      if (!after.messages.some(message => message.id === messageId)) throw commentsErrorDiagnostics.COMMENTS_R0003({ messageId })
      return after
    },
    async deleteMessage(threadId, messageId, now, writes, outcome) {
      const message = and(eq(messages.id, messageId), eq(messages.threadId, threadId))
      const changed = sql`exists (select 1 from ${messages} where ${message})`
      const mutation = (target: CommentsDatabase) => target.delete(messages).where(message)
      const results = await together(target => [
        ...writes ? [locked(target, threadId)] : [],
        touching(target, threadId, now, {}, writes ? changed : undefined),
        ...appWrites(writes, changed, target),
        writes ? mutation(target).returning({ id: messages.id }) : mutation(target),
      ])
      if (outcome && writes) outcome.changed = returnedRow(results.at(-1))
      return one(threadId)
    },
    async deleteThread(threadId, ownerId, writes, outcome) {
      const deletable = and(eq(threads.id, threadId), ownerId === undefined ? undefined
        : sql`not exists (select 1 from ${messages} where ${messages.threadId} = ${threadId} and ${messages.authorId} <> ${ownerId})`)
      const changed = sql`exists (select 1 from ${threads} where ${deletable})`
      const mutation = (target: CommentsDatabase) => target.delete(threads).where(deletable)
      const results = await together(target => [
        locked(target, threadId),
        ...appWrites(writes, changed, target),
        writes ? mutation(target).returning({ id: threads.id }) : mutation(target),
        target.delete(messages).where(and(eq(messages.threadId, threadId),
          sql`not exists (select 1 from ${threads} where ${threads.id} = ${threadId})`)),
      ])
      if (outcome && writes) outcome.changed = returnedRow(results.at(-2))
      return await find(threadId) === null
    },
    async setStatus(threadId, status, by, now, actor, ifUpdatedAt, writes, outcome) {
      const match = ifUpdatedAt === undefined ? undefined : eq(threads.updatedAt, ifUpdatedAt)
      const pendingReply = status === "resolved"
        ? sql`exists (select 1 from ${messages} where ${messages.threadId} = ${threadId} and ${messages.createdAt} > coalesce(${threads.resolvedAt}, 0))`
        : undefined
      const transition = writes ? and(match, or(ne(threads.status, status), pendingReply)) : match
      const update = (target: CommentsDatabase) => touching(target, threadId, now, status === "resolved"
        ? { resolvedBy: JSON.stringify(actor ? { ...by, actor } : by), status }
        : { resolvedAt: null, resolvedBy: null, status }, transition).returning({ id: threads.id })
      const changed = sql`exists (select 1 from ${threads} where ${and(eq(threads.id, threadId), transition)})`
      const results = writes
        ? await together(target => [
            target.update(threads).set({ id: threadId }).where(and(eq(threads.id, threadId), match)).returning({ id: threads.id }),
            ...appWrites(writes, changed, target),
            update(target),
          ])
        : [await update(db)]
      if (outcome && writes) outcome.changed = returnedRow(results.at(-1))
      const thread = await one(threadId)
      if (!returnedRow(results[0])) throw commentsErrors.COMMENTS_THREAD_CHANGED()
      return thread
    },
    async deleteScope(scope) {
      let removed: Array<{ id: string }> = []
      const deleteFrom = async (target: CommentsDatabase) => {
        removed = await target.delete(threads).where(eq(threads.scope, scope)).returning({ id: threads.id })
        for (const part of chunks(removed.map(row => row.id))) await target.delete(messages).where(inArray(messages.threadId, part))
      }
      if (typeof driver.batch === "function") {
        // SAFETY: a batch answers each statement in order; the second one returns the ids of the deleted threads.
        removed = (await driver.batch([
          db.delete(messages).where(inArray(messages.threadId, db.select({ id: threads.id }).from(threads).where(eq(threads.scope, scope)))),
          db.delete(threads).where(eq(threads.scope, scope)).returning({ id: threads.id }),
        ]) as [unknown, Array<{ id: string }>])[1]
      }
      else if (typeof driver.transaction === "function") await driver.transaction(deleteFrom)
      else await deleteFrom(db)
      return removed.map(row => row.id)
    },
    async deleteUser(userId) {
      const written = await db.selectDistinct({ id: messages.threadId }).from(messages).where(eq(messages.authorId, userId))
      const started = await db.select({ id: threads.id }).from(threads)
        .where(and(eq(threads.authorId, userId), or(isNotNull(threads.authorName), isNotNull(threads.authorImage))))
      const candidates = await db.select({ id: threads.id, resolvedBy: threads.resolvedBy }).from(threads)
        .where(and(isNotNull(threads.resolvedBy), containsQuotedString(threads.resolvedBy, userId)))
      const resolved = candidates.flatMap(({ id, resolvedBy }) => resolvedBy !== null && parseJson<CommentUser | undefined>(resolvedBy, commentUserSchema, undefined)?.id === userId
        ? [{ id, resolvedBy }]
        : [])
      const touched = [...new Set([...written, ...started, ...resolved].map(row => row.id))].sort()
      if (!touched.length) return []
      const now = Date.now()
      const parts = chunks(touched)
      await together(target => [
        ...parts.map(part => target.update(threads).set({ id: sql`${threads.id}` }).where(inArray(threads.id, part))),
        ...parts.map(part => target.delete(messages).where(and(eq(messages.authorId, userId), inArray(messages.threadId, part)))),
        ...parts.map(part => target.delete(threads).where(and(inArray(threads.id, part),
          sql`not exists (select 1 from ${messages} where ${messages.threadId} = ${threads.id})`))),
        ...parts.map(part => target.update(threads).set({ authorName: null, authorImage: null }).where(and(eq(threads.authorId, userId), inArray(threads.id, part)))),
        ...resolved.map(row => target.update(threads).set({ resolvedBy: null }).where(and(eq(threads.id, row.id), eq(threads.resolvedBy, row.resolvedBy)))),
        ...parts.map(part => target.update(threads).set({ updatedAt: newer(now) }).where(inArray(threads.id, part))),
      ])
      return touched
    },
    async knownUsersByIds(ids, canRead, scope) {
      const seen = new Map<string, CommentUser>()
      const readable = candidateThreadAccess(canRead)
      for (const part of chunks([...new Set(ids)])) {
        await collectKnownUsers(await candidateAuthors(inArray(messages.authorId, part), scope), seen, readable)
      }
      return [...seen.values()]
    },
    async knownUsers(query, limit, canRead, scope) {
      const name = sql`lower(coalesce(${messages.authorName}, ${messages.authorId}))`
      const matching = or(...nameSearchTerms(query.toLowerCase()).map(term => contains(name, term)))
      const seen = new Map<string, CommentUser>()
      const readable = candidateThreadAccess(canRead)
      let before: { createdAt: number, messageId: string } | undefined
      while (seen.size < limit) {
        const rows = await candidateAuthors(and(matching, before
          ? sql`(${messages.createdAt}, ${messages.id}) < (${before.createdAt}, ${before.messageId})`
          : undefined)!, scope).limit(candidateLimit)
        await collectKnownUsers(rows, seen, readable, limit)
        if (rows.length < candidateLimit) break
        before = rows.at(-1)!
      }
      return [...seen.values()]
    },
  }
}
