import { desc, isNotNull } from "drizzle-orm"
import { defineEventHandler } from "h3"
import { useDatabase } from "vite-hub/database"
import { inspectServerEnv } from "vite-hub/env"

import { runs } from "../databases/default"

export default defineEventHandler(async (event) => {
  const { entries } = await inspectServerEnv(event)
  const keys = entries.flatMap(entry => entry.description && entry.names?.length
    ? [{ name: entry.names.at(-1)!, unlocks: entry.description, status: entry.status }]
    : [])
  const { db } = useDatabase()
  const [last] = await db.select({ sandbox: runs.sandbox, at: runs.createdAt }).from(runs).where(isNotNull(runs.sandbox)).orderBy(desc(runs.createdAt)).limit(1)
  return { dev: import.meta.dev, keys, sandbox: last?.sandbox ? { ...last.sandbox, at: last.at } : undefined }
})
