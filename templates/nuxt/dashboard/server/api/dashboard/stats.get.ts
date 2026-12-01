import { defineEventHandler } from "h3"
import { feedbackStats } from "../../utils/stats"

export default defineEventHandler(() => feedbackStats())
