import { isNull } from "drizzle-orm"
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"
import { authSqliteSchema } from "vite-hub/auth/schema"

/**
 * One row for each linked project. A project belongs to one team, the Better Auth organization in `team_id`. Each link
 * has its own Ed25519 key pair: `key_sealed` is the private key, encrypted with `VITEHUB_CONSOLE_SECRET`, and
 * `public_key` is the value that the project keeps, so the Console can show it again. A row with `archived_at` is in
 * Trash: no read returns it and no call reaches it until someone restores it, and it still holds its URL in the team.
 */
export const consoleProjects = sqliteTable("console_projects", {
  id: text("id").primaryKey(),
  teamId: text("team_id").notNull().references(() => authSqliteSchema.organization.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  label: text("label"),
  keySealed: text("key_sealed").notNull(),
  publicKey: text("public_key").notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: integer("created_at").notNull(),
  archivedAt: integer("archived_at"),
  archivedBy: text("archived_by"),
}, table => [
  index("console_projects_team_idx").on(table.teamId),
  uniqueIndex("console_projects_team_url_uidx").on(table.teamId, table.url),
  index("console_projects_public_key_idx").on(table.publicKey),
  index("console_projects_url_idx").on(table.url),
])

/** True for a project that is not in Trash. */
export const projectNotInTrash = isNull(consoleProjects.archivedAt)
