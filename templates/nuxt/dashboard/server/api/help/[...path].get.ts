import { defineEventHandler, getRouterParam, HTTPError } from "nitro/h3"
import { renderContentHtml } from "vite-hub/content"
import content from "../../content"

export default defineEventHandler(async (event) => {
  const path = ["/help", getRouterParam(event, "path")].filter(Boolean).join("/")
  const page = await content.get(path)
  if (!page) throw new HTTPError({ status: 404, message: `No help page at ${path}.` })
  return { path, html: await renderContentHtml(page), navigation: await content.navigation(["help"]) }
})
