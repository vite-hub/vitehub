import { defineEventHandler } from "nitro/h3"
import { useDatabase } from "vite-hub/database"

import { repositories } from "../../databases/default"

export default defineEventHandler(async () => {
  const { db } = useDatabase()
  return await db.select().from(repositories).orderBy(repositories.addedAt)
})
