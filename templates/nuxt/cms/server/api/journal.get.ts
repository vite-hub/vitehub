import { renderContentHtml } from "vite-hub/content"
import { defineEventHandler } from "vite-hub/server"
import content from "../content"

export default defineEventHandler(async () => {
  const [home, posts] = await Promise.all([
    content.collection("home").get(),
    content.collection("posts").list({ sort: { field: "date", direction: "desc" } }),
  ])
  return {
    home: home && { data: home.data, html: home.body.trim() ? await renderContentHtml(home) : "" },
    posts: posts.items.map(({ id, url, data }) => ({
      id, url: url!, title: data.title, date: data.date, alt: data.alt,
      cover: data.image ? `/api/covers/${encodeURIComponent(id)}` : data.cover,
    })),
  }
})
