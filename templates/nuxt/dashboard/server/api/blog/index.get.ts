import { defineEventHandler } from "vite-hub/server"
import content from "../../content"

export default defineEventHandler(async () => {
  const { items } = await content.collection("posts").list()
  return items.map(post => ({ id: post.id, ...post.data })).sort((a, b) => b.date.localeCompare(a.date))
})
