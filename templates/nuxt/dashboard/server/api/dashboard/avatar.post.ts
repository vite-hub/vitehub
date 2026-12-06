import { defineEventHandler } from "vite-hub/server"
import { requireAuth, useAuth } from "vite-hub/auth/server"
import { blob } from "vite-hub/blob"

export default defineEventHandler(async (event) => {
  const { user } = await requireAuth(event)
  const [error, objects] = await blob.handleUpload(event, {
    formKey: "avatar",
    multiple: false,
    ensure: { types: ["image/png", "image/jpeg", "image/webp"], maxSize: "1MB" },
    onBeforeUpload: () => ({ pathname: `avatars/${user.id}` }),
  })
  if (error) throw error
  const image = `/avatars/${user.id}?v=${Date.now()}`
  await useAuth(event).api.updateUser({ body: { image }, headers: event.req.headers })
  return { image, size: objects[0]!.size }
})
