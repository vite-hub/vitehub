import { defineEventHandler } from "vite-hub/server"
import { requireAuth } from "vite-hub/auth/server"
import { kv } from "vite-hub/kv"
import { PreferencesSchema } from "../../../shared/preferences"

export default defineEventHandler(async (event) => {
  const { user } = await requireAuth(event)
  const [error, stored] = await kv.get(`preferences:${user.id}`, { schema: PreferencesSchema })
  if (error) throw error
  return stored ?? PreferencesSchema.parse({})
})
