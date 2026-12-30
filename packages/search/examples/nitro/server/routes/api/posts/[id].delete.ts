import { eq } from "drizzle-orm"
import { useDatabase } from "vite-hub/database"
import { useSearch } from "vite-hub/search"
import { defineEventHandler, getRouterParam } from "vite-hub/server"

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, "id")!
  const { db, schema } = useDatabase("default")
  await db.batch([
    db.delete(schema.posts).where(eq(schema.posts.id, id)),
    ...useSearch("posts").remove(id),
  ])
  return { id }
})
