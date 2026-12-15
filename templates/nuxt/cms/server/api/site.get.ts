import { defineEventHandler } from "vite-hub/server"
import content from "../content"

export default defineEventHandler(async () => {
  const [settings, pages] = await Promise.all([
    content.collection("settings").get(),
    content.collection("pages").list(),
  ])
  return {
    title: settings?.data.title ?? "Journal",
    description: settings?.data.description,
    pages: pages.items.map(page => ({ title: page.data.title, url: page.url! })),
  }
})
