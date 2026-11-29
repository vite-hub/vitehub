import { defineEventHandler, HTTPError } from "h3"
import { requireAuth, useAuth } from "vite-hub/auth/server"
import { blob } from "vite-hub/blob"

export default defineEventHandler(async (event) => {
  const { user } = await requireAuth(event)
  const form = await event.req.formData()
  const file = form.get("avatar")
  if (!(file instanceof File) || !["image/png", "image/jpeg", "image/webp"].includes(file.type)) throw new HTTPError({ status: 400, message: "Send a PNG, JPEG, or WebP image in the avatar field." })
  if (file.size > 1024 * 1024) throw new HTTPError({ status: 413, message: "The image must be 1 MB or smaller." })
  const [error, object] = await blob.put(`avatars/${user.id}`, file, { contentType: file.type })
  if (error) throw error
  const image = `/avatars/${user.id}?v=${Date.now()}`
  await useAuth(event).api.updateUser({ body: { image }, headers: event.req.headers })
  return { image, size: object.size }
})
