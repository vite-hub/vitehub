import { useDatabase } from "vite-hub/database"
import { sendQueue } from "vite-hub/queue"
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
    await db.insert(batches).values({ id: batch, total: list.length }).onConflictDoNothing()
    for (const repository of list) {
      const [error] = await sendQueue("review", { batch, repository })
      if (error) await digest({ runId: (await createRun(repository, "schedule", batch)).id, failure: { step: "checkout", detail: error.message } })
    }
    return { batch, repositories: list.length }
  },
})
