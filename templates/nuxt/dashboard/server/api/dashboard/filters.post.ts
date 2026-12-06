import { defineEventHandler, HTTPError, readValidatedBody } from "vite-hub/server"
import { requireAuth } from "vite-hub/auth/server"
import { requireRateLimit } from "vite-hub/rate-limit"
import { z } from "zod"
import { inboxFilters } from "../../utils/inbox-filters"

export default defineEventHandler(async (event) => {
  const { user } = await requireAuth(event)
  await requireRateLimit(event, "filters", { key: user.id, limit: 10, window: "1m" })
  const { text } = await readValidatedBody(event, z.object({ text: z.string().trim().min(1).max(300) }))
  const [error, selection] = await inboxFilters.resolve(text, { context: { text } })
  if (error) throw new HTTPError({ status: 422, message: error.message })
  return selection
})
