import { defineEventHandler, readValidatedBody } from "h3"
import * as v from "valibot"
import { requireAuth } from "vite-hub/auth/server"
import { kv } from "vite-hub/kv"
import { statuses } from "../../../shared/feedback"

const Preferences = v.object({
  inboxStatus: v.optional(v.picklist(["all", ...statuses]), "open"),
  density: v.optional(v.picklist(["comfortable", "compact"]), "comfortable"),
})

export type Preferences = v.InferOutput<typeof Preferences>

export default defineEventHandler(async (event) => {
  const { user } = await requireAuth(event)
  const key = `preferences:${user.id}`
  if (event.req.method === "PUT") {
    const preferences = await readValidatedBody(event, Preferences)
    const [error] = await kv.set(key, preferences)
    if (error) throw error
    return preferences
  }
  const [error, stored] = await kv.get<Preferences>(key)
  if (error) throw error
  return v.parse(Preferences, stored ?? {})
})
