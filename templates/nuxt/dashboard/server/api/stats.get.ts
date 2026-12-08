import { defineEventHandler } from "vite-hub/server"
import { feedbackStats } from "../utils/stats"

export default defineEventHandler(async () => {
  const stats = await feedbackStats()
  return { shipped: stats.status.done, planned: stats.status.planned, customers: stats.customers }
})
