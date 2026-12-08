import { eq } from "drizzle-orm"
import { defineEventHandler, getRouterParam, HTTPError } from "vite-hub/server"
import { useDatabase } from "vite-hub/database"

import { repositories } from "../../../databases/default"
import { digest } from "../../../utils/digest"
import { createRun, startReview } from "../../../utils/runs"

export default defineEventHandler(async (event) => {
  const { db } = useDatabase()
  const [repository] = await db.select().from(repositories).where(eq(repositories.id, getRouterParam(event, "id")!))
  if (!repository) throw new HTTPError({ status: 404, message: "Repository not found." })
  const run = await createRun(repository, "manual")
  try {
    await startReview(run.id)
  }
  catch (error) {
    await digest({ runId: run.id, failure: { step: "checkout", detail: error instanceof Error ? error.message : String(error) } })
    throw error
  }
  return run
})
