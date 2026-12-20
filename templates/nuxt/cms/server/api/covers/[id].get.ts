import { blob } from "vite-hub/blob"
import { defineEventHandler, getRouterParam, HTTPError } from "vite-hub/server"
import content, { coverTypes, isCoverPath } from "../../content"

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, "id", { decode: true })!
  const page = await content.collection("pages").get(id, { ref: "published" })
  const image = page?.data.image
  if (!image || !isCoverPath(image.pathname)) throw new HTTPError({ status: 404 })
  const response = await blob.serve(event.req, encodeURIComponent(image.pathname))
  if (response.ok && !coverTypes.includes(response.headers.get("content-type") ?? "")) throw new HTTPError({ status: 404 })
  return response
})
