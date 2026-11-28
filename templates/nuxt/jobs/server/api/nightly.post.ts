import { defineEventHandler } from "h3"
import { runSchedule } from "vite-hub/schedule"

import { requireAdmin } from "../utils/admin"

// Runs the nightly Schedule now, the same way the cron does at 03:00.
export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const [error, run] = await runSchedule("nightly-review")
  if (error) throw error
  return run
})
