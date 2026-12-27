import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { defineDatabase } from "vite-hub/database"

export default defineDatabase({
  schema: {
    posts: sqliteTable("posts", {
      id: text("id").primaryKey(),
      title: text("title").notNull(),
      body: text("body").notNull(),
      published: integer("published", { mode: "boolean" }).notNull().default(false),
    }),
  },
})
