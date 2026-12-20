import { Buffer } from "node:buffer"
import { blob } from "vite-hub/blob"
import { renderContentHtml } from "vite-hub/content"
import { defineEventHandler, getQuery, HTTPError } from "vite-hub/server"
import content, { coverMaxMB, coverTypes, isCoverPath } from "../content"

async function previewCover(id: string, pathname: string) {
  const frame = content.preview.frame()
  if (!content.preview.active() && !(frame?.collection === "pages" && frame.id === id)) return
  if (!isCoverPath(pathname)) return
  const draft = await content.collection("pages").get(id, { ref: "draft" })
  if (draft?.data.image?.pathname !== pathname) return
  const [error, file] = await blob.get(pathname, { maxBytes: coverMaxMB * 1024 * 1024 })
  if (error || !file || !coverTypes.includes(file.type)) return
  return `data:${file.type};base64,${Buffer.from(await file.arrayBuffer()).toString("base64")}`
}

export default defineEventHandler(async (event) => {
  const path = String(getQuery(event).path)
  const match = path === "/" ? null : await content.resolve(path)
  const page = match?.collection === "pages" ? await content.collection("pages").get(match.id) : null
  const doc = path === "/" ? await content.collection("home").get() : page
  if (!doc) throw new HTTPError({ status: 404 })
  const { data, collection, id, url } = doc
  const image = page?.data.image
  return {
    collection, id, url, data,
    html: await renderContentHtml(doc),
    cover: image ? `/api/covers/${encodeURIComponent(id)}` : data.cover,
    previewCover: image ? await previewCover(id, image.pathname) : undefined,
    alt: data.alt,
  }
})
