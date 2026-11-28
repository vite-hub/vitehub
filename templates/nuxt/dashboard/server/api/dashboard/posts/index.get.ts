import { defineEventHandler } from "h3"
import content from "../../../content"

export default defineEventHandler(async () => {
  const posts = content.collection("posts")
  const [drafts, published] = await Promise.all([posts.list({ ref: "draft" }), posts.list()])
  const live = new Map(published.items.map(post => [post.id, post.digest]))
  return drafts.items
    .map(post => ({ id: post.id, ...post.data, state: live.get(post.id) === post.digest ? "published" : live.has(post.id) ? "changed" : "draft" }))
    .sort((a, b) => b.date.localeCompare(a.date))
})
