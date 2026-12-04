import { defineQueue } from "vite-hub/queue"

import { digest } from "../utils/digest"
import { startReview } from "../utils/runs"

const maxStartAttempts = 4

export default defineQueue<{ runId: string }>({
  handler: async ({ attempts, payload }) => {
    try {
      await startReview(payload.runId)
    }
    catch (error) {
      if (attempts < maxStartAttempts) throw error
      await digest({ runId: payload.runId, failure: { step: "checkout", detail: error instanceof Error ? error.message : String(error) } })
    }
  },
})
