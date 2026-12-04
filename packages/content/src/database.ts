import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"

import type { AnySQLiteColumn, SQLiteTableWithColumns } from "drizzle-orm/sqlite-core"

type SessionColumn<Data, NotNull extends boolean, PrimaryKey extends boolean = false> = AnySQLiteColumn<{
  data: Data
  hasDefault: false
  isPrimaryKey: PrimaryKey
  notNull: NotNull
  tableName: "vitehub_content_sessions"
}> & { _: { generated: undefined } }

/** The `vitehub_content_sessions` table, typed explicitly so its declaration can be emitted. */
export type ContentSessionsTable = SQLiteTableWithColumns<{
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
  dialect: "sqlite"
  isAlias: false
  name: "vitehub_content_sessions"
  schema: undefined
}>

// SAFETY: ContentSessionsTable mirrors the columns constructed here.
const contentSessions = sqliteTable("vitehub_content_sessions", {
  workspace: text("workspace").notNull(),
  collection: text("collection").notNull(),
  document: text("document").notNull(),
  session: text("session").notNull(),
  userId: text("user_id").notNull(),
  userName: text("user_name"),
  userImage: text("user_image"),
  kind: text("kind", { enum: ["view", "edit", "live"] }).notNull(),
  acquiredAt: integer("acquired_at"),
  renewedAt: integer("renewed_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
  lastInputAt: integer("last_input_at"),
}, table => [
  primaryKey({ columns: [table.workspace, table.collection, table.document, table.session] }),
  index("vitehub_content_sessions_expiry").on(table.workspace, table.expiresAt),
]) as unknown as ContentSessionsTable

/**
 * The table behind `content.sessions`: presence and edit leases of Content documents. Add it to the Database of the
 * Content Workspace, next to `workspaceHistorySchema`, and apply its migration.
 */
export const contentSessionsSchema: { contentSessions: ContentSessionsTable } = { contentSessions }
