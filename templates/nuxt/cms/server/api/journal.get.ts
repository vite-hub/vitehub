import { renderContentHtml } from "vite-hub/content"
import { defineEventHandler } from "vite-hub/server"
import content, { postDate } from "../content"

export default defineEventHandler(async () => {
  const [home, posts] = await Promise.all([
    content.collection("home").get(),
    content.collection("posts").all(),
  ])
  return {
    home: home && { data: home.data, html: home.body.trim() ? await renderContentHtml(home) : "" },
    posts: posts.map(({ id, url, data }) => ({
      id, url: url!, title: data.title, date: postDate.safeParse(data.date).data, alt: data.alt,
      cover: data.image ? `/api/covers/${encodeURIComponent(id)}` : data.cover,
    })).sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "")),
  }
})
