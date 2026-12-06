import { desc, eq, getColumns } from "drizzle-orm"
import { defineEventHandler, getQuery } from "vite-hub/server"
import { useDatabase } from "vite-hub/database"

import { runs } from "../../databases/default"

export default defineEventHandler(async (event) => {
  const { repository } = getQuery(event)
  const { db } = useDatabase()
  const { report: _report, ...summary } = getColumns(runs)
  return await db.select(summary).from(runs)
    .where(typeof repository === "string" ? eq(runs.repositoryId, repository) : undefined)
    .orderBy(desc(runs.createdAt))
    .limit(50)
})
