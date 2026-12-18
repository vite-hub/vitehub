/**
 * The teams in Trash. A team is a Better Auth `organization` row, which the Console does not extend, so one row here
 * marks a team as archived: who moved it to Trash and when. The team keeps its members, invitations, and API keys, so
 * all of them come back when the row goes. Deleting the team deletes the row.
 *
 * Every read of the teams of a person uses `teamNotInTrash()`, so an archived team is in no list and takes no call.
 * This module does not archive, restore, or delete a team: `teams.ts` does.
 */
import { eq, exists, notExists } from "drizzle-orm"
import { integer, QueryBuilder, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { authSqliteSchema } from "vite-hub/auth/schema"

import type { SQL, SQLWrapper } from "drizzle-orm"

export const consoleArchivedTeams = sqliteTable("console_archived_teams", {
  teamId: text("team_id").primaryKey().references(() => authSqliteSchema.organization.id, { onDelete: "cascade" }),
  archivedAt: integer("archived_at").notNull(),
  archivedBy: text("archived_by").notNull(),
})

const archived = (teamId: SQLWrapper) => new QueryBuilder().select({ id: consoleArchivedTeams.teamId }).from(consoleArchivedTeams).where(eq(consoleArchivedTeams.teamId, teamId))

/** True for the id of a team in Trash. */
export function teamInTrash(teamId: SQLWrapper): SQL {
  return exists(archived(teamId))
}

/** True for the id of a team that is not in Trash. */
export function teamNotInTrash(teamId: SQLWrapper): SQL {
  return notExists(archived(teamId))
}
