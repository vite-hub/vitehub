import { eq } from "drizzle-orm"
import { defineEventHandler, getRouterParam } from "vite-hub/server"
import { useDatabase } from "vite-hub/database"

import { repositories } from "../../../databases/default"

export default defineEventHandler(async (event) => {
  const { db } = useDatabase()
  await db.delete(repositories).where(eq(repositories.id, getRouterParam(event, "id")!))
  return new Response(null, { status: 204 })
})
