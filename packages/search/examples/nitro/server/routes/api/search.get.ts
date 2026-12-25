import { desc, eq } from "drizzle-orm"
import { useDatabase } from "vite-hub/database"
import { useSearch } from "vite-hub/search"
import { defineEventHandler, getQuery } from "vite-hub/server"

export default defineEventHandler(async (event) => {
  const { db, schema } = useDatabase("default")
  const match = useSearch("posts").match(String(getQuery(event).q ?? ""))
  return await db.select({ id: schema.posts.id, title: schema.posts.title, snippet: match.snippet })
    .from(schema.posts)
    .innerJoin(match, eq(match.id, schema.posts.id))
    .where(eq(schema.posts.published, true))
    .orderBy(desc(match.score))
    .limit(20)
})
