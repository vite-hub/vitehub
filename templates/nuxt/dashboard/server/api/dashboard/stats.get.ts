import { defineEventHandler } from "nitro/h3"
import { feedbackStats } from "../../utils/stats"

export default defineEventHandler(() => feedbackStats())
