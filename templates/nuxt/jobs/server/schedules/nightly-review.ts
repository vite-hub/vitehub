import { useDatabase } from "vite-hub/database"
import { useQueue } from "vite-hub/queue"
import { defineSchedule } from "vite-hub/schedule"

import { batches, repositories } from "../databases/default"
import { digest } from "../utils/digest"
import { createRun } from "../utils/runs"

export default defineSchedule({
  cron: "0 3 * * *",
  manual: true,
  async handler({ scheduledAt }) {
    const { db } = useDatabase()
    const batch = scheduledAt.toISOString()
    const list = await db.select().from(repositories).orderBy(repositories.addedAt)
    const members = await Promise.all(list.map(repository => createRun(repository, "schedule", batch)))
    await db.insert(batches).values({ id: batch, total: list.length }).onConflictDoNothing()
    for (const run of members) {
      const [error] = await useQueue("review").send({ runId: run.id })
      if (error) await digest({ runId: run.id, failure: { step: "checkout", detail: error.message } })
    }
    return { batch, repositories: list.length }
  },
})
