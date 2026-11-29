import { defineQueue } from "vite-hub/queue"

import { startReview } from "../utils/runs"

export default defineQueue<{ runId: string }>({
  concurrency: 4,
  handler: async ({ payload }) => {
    await startReview(payload.runId)
  },
})
