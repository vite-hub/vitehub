import { defineEventHandler } from "vite-hub/server"
import { feedbackStats } from "../../utils/stats"

export default defineEventHandler(() => feedbackStats())
