import { useDatabase } from "vite-hub/database"
import { useSearch } from "vite-hub/search"
import { defineEventHandler, readBody } from "vite-hub/server"

export default defineEventHandler(async (event) => {
  const post = await readBody<{ id: string, title: string, body: string, published: boolean }>(event)
  const { db, schema } = useDatabase("default")
  await db.batch([
    db.insert(schema.posts).values(post),
    ...useSearch("posts").put({ id: post.id, title: post.title, body: post.body }),
  ])
  return { id: post.id }
})
