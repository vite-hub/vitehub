import { defineEventHandler } from "vite-hub/server"
import { useSchedule } from "vite-hub/schedule"

export default defineEventHandler(async () => {
  const [error, run] = await useSchedule("nightly-review").run()
  if (error) throw error
  return run
})
