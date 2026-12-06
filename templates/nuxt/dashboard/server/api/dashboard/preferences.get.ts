import { defineEventHandler } from "vite-hub/server"
import { requireAuth } from "vite-hub/auth/server"
import { kv } from "vite-hub/kv"
import { type Preferences, PreferencesSchema } from "../../../shared/preferences"

export default defineEventHandler(async (event) => {
  const { user } = await requireAuth(event)
  const [error, stored] = await kv.get<Preferences>(`preferences:${user.id}`)
  if (error) throw error
  return PreferencesSchema.parse(stored ?? {})
})
