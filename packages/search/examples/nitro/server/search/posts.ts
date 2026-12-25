import { asc, gt } from "drizzle-orm"
import { useDatabase } from "vite-hub/database"
import { defineSearch } from "vite-hub/search"

export default defineSearch({
  fields: ["title", "body"],
  rows: ({ after, limit }) => {
    const { db, schema } = useDatabase("default")
    return db.select({ id: schema.posts.id, title: schema.posts.title, body: schema.posts.body })
      .from(schema.posts)
      .where(after ? gt(schema.posts.id, after) : undefined)
      .orderBy(asc(schema.posts.id))
      .limit(limit)
  },
})
