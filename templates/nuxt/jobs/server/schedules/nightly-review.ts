import { kv } from "vite-hub/kv"
import { sendQueue } from "vite-hub/queue"
import { defineSchedule } from "vite-hub/schedule"

import { createRun, listRepositories } from "../utils/runs"
import digest from "../workflows/review/04.digest"

export default defineSchedule({
  cron: "0 3 * * *",
  manual: true,
  async handler({ scheduledAt }) {
    const repositories = await listRepositories()
    const batch = scheduledAt.toISOString()
    const runIds = await Promise.all(repositories.map(async repository => (await createRun(repository, "schedule", batch)).id))
    const [error] = await kv.set(`batches:${batch}`, { batch, runIds })
    if (error) throw error
    const rejected: { runId: string, detail: string }[] = []
    for (const runId of runIds) {
      const [queueError] = await sendQueue("review", { runId })
      if (queueError) rejected.push({ runId, detail: queueError.message })
    }
    for (const { runId, detail } of rejected) await digest({ runId, failure: { step: "checkout", detail } })
    return { batch, runs: runIds.length }
  },
})
