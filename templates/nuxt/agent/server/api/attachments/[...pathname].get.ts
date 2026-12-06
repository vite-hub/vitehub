import { defineEventHandler, getRouterParam, HTTPError } from "vite-hub/server"
import { requireAuth } from "vite-hub/auth/server"
import { blob } from "vite-hub/blob"

export default defineEventHandler(async (event) => {
  const pathname = getRouterParam(event, "pathname")!
  if (!pathname.startsWith(`${(await requireAuth(event)).user.id}/`)) throw new HTTPError({ status: 404, message: "Attachment not found." })
  return blob.serve(event.req, pathname)
})
