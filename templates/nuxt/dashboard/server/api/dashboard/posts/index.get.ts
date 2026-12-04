import { defineEventHandler } from "vite-hub/server"
import content from "../../../content"

export default defineEventHandler(async () => {
  const posts = content.collection("posts")
  const [drafts, published] = await Promise.all([posts.list({ ref: "draft" }), posts.list()])
  const live = new Map(published.items.map(post => [post.id, post.digest]))
  const state = (id: string, digest: string): "published" | "changed" | "draft" => live.get(id) === digest ? "published" : live.has(id) ? "changed" : "draft"
  return drafts.items
    .map(post => ({ id: post.id, ...post.data, state: state(post.id, post.digest) }))
    .sort((a, b) => b.date.localeCompare(a.date))
})
