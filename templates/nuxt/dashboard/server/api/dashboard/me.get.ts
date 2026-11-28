import { defineEventHandler } from "h3"
import { requireAuth } from "vite-hub/auth/server"

export default defineEventHandler(async (event) => {
  const { user } = await requireAuth(event)
  return { id: user.id, name: user.name, email: user.email, image: user.image ?? null }
})
