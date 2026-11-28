import { kv } from "vite-hub/kv"
import { sendQueue } from "vite-hub/queue"
import { defineSchedule } from "vite-hub/schedule"

import { createRun, listRepositories } from "../utils/runs"

export default defineSchedule({
  cron: "0 3 * * *",
  manual: true,
  async handler({ scheduledAt }) {
    const repositories = await listRepositories()
    const batch = scheduledAt.toISOString()
    const runIds: string[] = []
    for (const repository of repositories) {
      const run = await createRun(repository, "schedule", batch)
      runIds.push(run.id)
      const [error] = await sendQueue("review", { runId: run.id })
      if (error) throw error
    }
    const [error] = await kv.set(`batches:${batch}`, { batch, runIds })
    if (error) throw error
    return { batch, runs: runIds.length }
  },
})
