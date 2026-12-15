import { Buffer } from "node:buffer"
import { blob } from "vite-hub/blob"
import { renderContentHtml } from "vite-hub/content"
import { defineEventHandler, getQuery, HTTPError } from "vite-hub/server"
import content, { coverMaxMB, coverTypes, isCoverPath, postDate } from "../content"

async function previewCover(id: string, pathname: string) {
  const frame = content.preview.frame()
  if (!content.preview.active() && !(frame?.collection === "posts" && frame.id === id)) return
  if (!isCoverPath(pathname)) return
  const draft = await content.collection("posts").get(id, { ref: "draft" })
  if (draft?.data.image?.pathname !== pathname) return
  const [error, file] = await blob.get(pathname, { maxBytes: coverMaxMB * 1024 * 1024 })
  if (error || !file || !coverTypes.includes(file.type)) return
  return `data:${file.type};base64,${Buffer.from(await file.arrayBuffer()).toString("base64")}`
}

export default defineEventHandler(async (event) => {
  const page = await content.resolve(String(getQuery(event).path))
  if (page?.collection !== "posts" && page?.collection !== "pages") throw new HTTPError({ status: 404 })
  const doc = await content.collection(page.collection).get(page.id)
  if (!doc) throw new HTTPError({ status: 404 })
  const { data, collection, id, url } = doc
  return {
    collection, id, url, data,
    html: await renderContentHtml(doc),
    date: "date" in data ? postDate.safeParse(data.date).data : undefined,
    cover: "image" in data && data.image ? `/api/covers/${encodeURIComponent(id)}` : "cover" in data ? data.cover : undefined,
    previewCover: "image" in data && data.image ? await previewCover(id, data.image.pathname) : undefined,
    alt: "alt" in data ? data.alt : undefined,
  }
})
