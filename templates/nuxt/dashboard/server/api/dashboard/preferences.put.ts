import { defineEventHandler, readValidatedBody } from "vite-hub/server"
import { requireAuth } from "vite-hub/auth/server"
import { kv } from "vite-hub/kv"
import { PreferencesSchema } from "../../../shared/preferences"

export default defineEventHandler(async (event) => {
  const { user } = await requireAuth(event)
  const preferences = await readValidatedBody(event, PreferencesSchema)
  const [error] = await kv.set(`preferences:${user.id}`, preferences)
  if (error) throw error
  return preferences
})
