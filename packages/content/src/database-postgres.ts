import { bigint, index, pgTable, primaryKey, text } from "drizzle-orm/pg-core"

import type { AnyPgColumn, PgTableWithColumns } from "drizzle-orm/pg-core"

type SessionColumn<Data, NotNull extends boolean> = AnyPgColumn<{
  data: Data
  hasDefault: false
  isPrimaryKey: false
  notNull: NotNull
  tableName: "vitehub_content_sessions"
}> & { _: { generated: undefined } }

/** The Postgres `vitehub_content_sessions` table, typed explicitly so its declaration can be emitted. */
export type ContentPostgresSessionsTable = PgTableWithColumns<{
  columns: {
    workspace: SessionColumn<string, true>
    collection: SessionColumn<string, true>
    document: SessionColumn<string, true>
    session: SessionColumn<string, true>
    userId: SessionColumn<string, true>
    userName: SessionColumn<string, false>
    userImage: SessionColumn<string, false>
    kind: SessionColumn<"view" | "edit" | "live", true>
    acquiredAt: SessionColumn<number, false>
    renewedAt: SessionColumn<number, true>
    expiresAt: SessionColumn<number, true>
    lastInputAt: SessionColumn<number, false>
  }
  dialect: "pg"
  isAlias: false
  name: "vitehub_content_sessions"
  schema: undefined
}>

// SAFETY: ContentPostgresSessionsTable mirrors the columns constructed here.
const contentSessions = pgTable("vitehub_content_sessions", {
  workspace: text("workspace").notNull(),
  collection: text("collection").notNull(),
  document: text("document").notNull(),
  session: text("session").notNull(),
  userId: text("user_id").notNull(),
  userName: text("user_name"),
  userImage: text("user_image"),
  kind: text("kind", { enum: ["view", "edit", "live"] }).notNull(),
  acquiredAt: bigint("acquired_at", { mode: "number" }),
  renewedAt: bigint("renewed_at", { mode: "number" }).notNull(),
  expiresAt: bigint("expires_at", { mode: "number" }).notNull(),
  lastInputAt: bigint("last_input_at", { mode: "number" }),
}, table => [
  primaryKey({ columns: [table.workspace, table.collection, table.document, table.session] }),
  index("vitehub_content_sessions_expiry").on(table.workspace, table.expiresAt),
]) as unknown as ContentPostgresSessionsTable

/**
 * The Postgres table behind `content.sessions`. Add it to the Postgres Database of the Content Workspace, next to
 * `workspaceHistorySchema` from `vite-hub/workspace/blob-database/postgres`, and apply its migration.
 */
export const contentSessionsSchema: { contentSessions: ContentPostgresSessionsTable } = { contentSessions }
