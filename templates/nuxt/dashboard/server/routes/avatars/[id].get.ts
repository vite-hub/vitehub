import { defineEventHandler, getValidatedRouterParams } from "vite-hub/server"
import { blob } from "vite-hub/blob"
import { z } from "zod"

export default defineEventHandler(async (event) => {
  const { id } = await getValidatedRouterParams(event, z.object({ id: z.string().regex(/^[\w-]+$/) }))
  return blob.serve(event.req, `avatars/${id}`, { cacheControl: "public, max-age=31536000, immutable" })
})
