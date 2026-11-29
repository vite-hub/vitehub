import { defineEventHandler, getValidatedRouterParams } from "h3"
import * as v from "valibot"
import { blob } from "vite-hub/blob"

export default defineEventHandler(async (event) => {
  const { id } = await getValidatedRouterParams(event, v.object({ id: v.pipe(v.string(), v.regex(/^[\w-]+$/)) }))
  return blob.serve(event.req, `avatars/${id}`, { cacheControl: "public, max-age=31536000, immutable" })
})
