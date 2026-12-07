import { defineEventHandler } from "vite-hub/server"
import { runSchedule } from "vite-hub/schedule"

export default defineEventHandler(async () => {
  const [error, run] = await runSchedule("nightly-review")
  if (error) throw error
  return run
})
