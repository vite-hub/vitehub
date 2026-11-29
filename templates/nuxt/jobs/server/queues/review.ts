import { defineQueue } from "vite-hub/queue"

import type { Repository } from "#shared/jobs"

import { createRun, startReview } from "../utils/runs"

export default defineQueue<{ batch: string, repository: Repository }>({
  concurrency: 4,
  handler: async ({ payload }) => {
    const run = await createRun(payload.repository, "schedule", payload.batch)
    await startReview(run.id)
  },
})
