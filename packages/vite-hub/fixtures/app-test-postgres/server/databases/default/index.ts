import { jsonb, pgTable, serial } from "drizzle-orm/pg-core"
import { defineDatabase } from "vite-hub/database"

export default defineDatabase({
  connection: { url: process.env.DATABASE_URL },
  dialect: "postgresql",
  driver: "postgres-js",
  schema: {
    events: pgTable("events", {
      id: serial("id").primaryKey(),
      payload: jsonb("payload").$type<{ kind: string, tags: string[] }>().notNull(),
    }),
  },
})
