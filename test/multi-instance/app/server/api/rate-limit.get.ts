import { defineHandler, getQuery } from "h3"
import { checkRateLimit } from "vite-hub/rate-limit"

export default defineHandler(async (event) => {
  const key = String(getQuery(event).key)
  const [error] = await checkRateLimit(event, "multi-instance", { key, limit: 10, window: "1m" })
  if (error?.code === "RATE_LIMIT_UNAVAILABLE") throw error
  return { allowed: !error }
})
