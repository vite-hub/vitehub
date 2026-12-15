import { renderContentHtml } from "vite-hub/content"
import { defineEventHandler, getQuery, HTTPError } from "vite-hub/server"
import content from "../content"

export default defineEventHandler(async (event) => {
  const page = await content.resolve(String(getQuery(event).path))
  if (page?.collection !== "posts" && page?.collection !== "pages") throw new HTTPError({ status: 404 })
  const doc = await content.collection(page.collection).get(page.id)
  if (!doc) throw new HTTPError({ status: 404 })
  const { data, collection, id, url } = doc
  return {
    collection, id, url, data,
    html: await renderContentHtml(doc),
    date: "date" in data ? data.date : undefined,
    cover: "image" in data && data.image ? `/api/covers/${encodeURIComponent(id)}` : "cover" in data ? data.cover : undefined,
    alt: "alt" in data ? data.alt : undefined,
  }
})
