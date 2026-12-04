import { desc, isNotNull } from "drizzle-orm"
import { defineEventHandler } from "nitro/h3"
import { useDatabase } from "vite-hub/database"

import { digests } from "../databases/default"

export default defineEventHandler(async () => {
  const { db } = useDatabase()
  return await db.select().from(digests).where(isNotNull(digests.createdAt)).orderBy(desc(digests.createdAt)).limit(20)
})
