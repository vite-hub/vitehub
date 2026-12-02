import { pgTable, serial, text } from "drizzle-orm/pg-core"
import { defineDatabase } from "vite-hub/database"
import { workspaceHistorySchema } from "vite-hub/workspace/blob-database/postgres"

export default defineDatabase({
  connection: { url: process.env.DATABASE_URL },
  dialect: "postgresql",
  schema: {
    notes: pgTable("notes", { id: serial("id").primaryKey(), title: text("title").notNull() }),
    ...workspaceHistorySchema,
  },
})
