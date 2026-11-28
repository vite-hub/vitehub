import { defineEventHandler } from "h3"
import { runSchedule } from "vite-hub/schedule"

import { requireAdmin } from "../utils/admin"

export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const [error, run] = await runSchedule("nightly-review")
  if (error) throw error
  return run
})
