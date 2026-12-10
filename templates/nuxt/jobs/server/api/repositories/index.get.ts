import { defineEventHandler } from "vite-hub/server"
import { useDatabase } from "vite-hub/database"

import { repositories } from "../../databases/default"

export default defineEventHandler(async () => {
  const { db } = useDatabase()
  return await db.select().from(repositories).orderBy(repositories.addedAt)
})
