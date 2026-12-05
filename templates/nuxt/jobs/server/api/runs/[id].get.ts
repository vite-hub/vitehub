import { asc, eq } from "drizzle-orm"
import { defineEventHandler, getRouterParam, HTTPError } from "vite-hub/server"
import { useDatabase } from "vite-hub/database"

import type { Run } from "#shared/jobs"

import { runLogs, runs } from "../../databases/default"

export default defineEventHandler(async (event): Promise<Run> => {
  const { db } = useDatabase()
  const id = getRouterParam(event, "id")!
  const [run] = await db.select().from(runs).where(eq(runs.id, id))
  if (!run) throw new HTTPError({ status: 404, message: "Run not found." })
  const log = await db.select({ at: runLogs.at, step: runLogs.step, text: runLogs.text }).from(runLogs).where(eq(runLogs.runId, id)).orderBy(asc(runLogs.id))
  return { ...run, log }
})
