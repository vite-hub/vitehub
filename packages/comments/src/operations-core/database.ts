import { sql } from "drizzle-orm"
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core"

/** Options of `commentsSqliteTables()`. */
export interface CommentsSqliteTablesOptions {
  /** The start of each table and index name, such as `vitehub_comment`. */
  prefix: string
  /**
   * The column that `scope` of threads and counters references, such as the id of a project. Deleting that row
   * deletes its threads and counters. Without it, `scope` is free text.
   */
  scope?: () => AnySQLiteColumn
}

/**
 * The thread, message, and counter tables of Comments under other names, for an app that keeps more than one set
 * in one Database. Pass them to `installComments({ tables, tenant })`. Messages have no foreign key to their thread,
 * because a thread is stored after its first message: delete the messages of a deleted thread with a trigger.
 */
export function commentsSqliteTables(options: CommentsSqliteTablesOptions) {
  const { prefix, scope } = options
  const scopeColumn = () => scope ? text("scope").notNull().references(scope, { onDelete: "cascade" }) : text("scope").notNull()
  const commentThreads = sqliteTable(`${prefix}_threads`, {
    id: text("id").primaryKey(),
    scope: scopeColumn(),
    n: integer("n").notNull(),
    subjectKind: text("subject_kind").notNull(),
    subjectId: text("subject_id").notNull(),
    anchor: text("anchor").notNull(),
    status: text("status", { enum: ["open", "resolved"] }).notNull(),
    resolvedBy: text("resolved_by"),
    resolvedAt: integer("resolved_at"),
    authorId: text("author_id").notNull(),
    authorName: text("author_name"),
    authorImage: text("author_image"),
    actor: text("actor"),
    metadata: text("metadata"),
    context: text("context"),
    revision: integer("revision"),
    requestId: text("request_id"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  }, table => [
    uniqueIndex(`${prefix}_threads_scope_n`).on(table.scope, table.n),
    uniqueIndex(`${prefix}_threads_scope_request`).on(table.scope, table.requestId),
    index(`${prefix}_threads_subject`).on(table.subjectKind, table.subjectId),
    index(`${prefix}_threads_status`).on(table.status, table.updatedAt),
    index(`${prefix}_threads_updated`).on(table.updatedAt, table.id),
    index(`${prefix}_threads_scope_updated`).on(table.scope, table.updatedAt, table.id),
    index(`${prefix}_threads_subject_updated`).on(table.subjectKind, table.subjectId, table.updatedAt, table.id),
    index(`${prefix}_threads_scope_subject_updated`).on(table.scope, table.subjectKind, table.subjectId, table.updatedAt, table.id),
    index(`${prefix}_threads_author_updated`).on(table.authorId, table.updatedAt, table.id),
    index(`${prefix}_threads_resolved_by`).on(table.id, table.resolvedBy).where(sql`resolved_by IS NOT NULL`),
  ])
  const commentMessages = sqliteTable(`${prefix}_messages`, {
    id: text("id").primaryKey(),
    threadId: text("thread_id").notNull(),
    body: text("body").notNull(),
    authorId: text("author_id").notNull(),
    authorName: text("author_name"),
    authorImage: text("author_image"),
    actor: text("actor"),
    mentions: text("mentions").notNull(),
    attachments: text("attachments").notNull(),
    createdAt: integer("created_at").notNull(),
    editedAt: integer("edited_at"),
  }, table => [
    index(`${prefix}_messages_thread`).on(table.threadId, table.createdAt),
    index(`${prefix}_messages_author_created`).on(table.authorId, table.createdAt, table.id),
    index(`${prefix}_messages_created`).on(table.createdAt, table.id),
    index(`${prefix}_messages_attachments`).on(table.id, table.threadId, table.attachments).where(sql`attachments <> '[]'`),
  ])
  const commentCounters = sqliteTable(`${prefix}_counters`, {
    scope: (scope ? scopeColumn() : text("scope")).primaryKey(),
    next: integer("next").notNull(),
  })
  return { commentThreads, commentMessages, commentCounters }
}

const defaultTables = commentsSqliteTables({ prefix: "vitehub_comment" })

/**
 * Threads of comments. `n` is unique inside `scope`, which is what `?comment=<n>` names. `anchor`, `actor`,
 * `resolvedBy`, `metadata`, and `context` hold JSON. Times are milliseconds since the epoch.
 */
export const commentThreads = defaultTables.commentThreads

/** One Markdown message. The first message of a thread is the comment. `mentions` holds ids and optional names as JSON. `attachments` holds a JSON list. */
export const commentMessages = defaultTables.commentMessages

/**
 * The next thread number of each scope. A number is handed out once, so a deleted thread never gives its number to a
 * new one, and a link such as `?comment=3` keeps naming the same thread.
 */
export const commentCounters = defaultTables.commentCounters

/**
 * The pull request comment of each message, when `defineComments({ forge })` posts threads. `id` is a message id,
 * `summary:<repository>#<pull request>`, or `cleanup:<repository>#<remote id>` for a pending delete.
 */
export const commentForge = sqliteTable("vitehub_comment_forge", {
  id: text("id").primaryKey(),
  threadId: text("thread_id"),
  repository: text("repository").notNull(),
  pullRequest: integer("pull_request").notNull(),
  remoteId: text("remote_id"),
  nodeId: text("node_id"),
  url: text("url"),
  digest: text("digest"),
  postedAs: text("posted_as", { enum: ["author", "app"] }),
  minimized: integer("minimized", { mode: "boolean" }).notNull().default(false),
  error: text("error"),
  updatedAt: integer("updated_at").notNull(),
}, table => [
  index("vitehub_comment_forge_thread").on(table.threadId),
  index("vitehub_comment_forge_pull_request").on(table.repository, table.pullRequest),
])

/**
 * The tables of Comments, for SQLite, libSQL, and D1. ViteHub adds them to the Database for you; add them to a
 * Database Definition yourself only without ViteHub. For Postgres use `@vite-hub/comments/database/postgres`. The keys
 * carry the prefix too: ViteHub merges them into the app's Database schema, which may have its own `commentThreads`.
 */
export const commentsSchema = {
  vitehubCommentThreads: commentThreads,
  vitehubCommentMessages: commentMessages,
  vitehubCommentCounters: commentCounters,
  vitehubCommentForge: commentForge,
}
