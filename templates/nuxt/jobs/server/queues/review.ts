import { kv } from "vite-hub/kv"
import { defineQueue } from "vite-hub/queue"
import { startWorkflow } from "vite-hub/workflow"

export default defineQueue<{ runId: string }>({
  handler: async ({ payload }) => {
    const key = `workflows:${payload.runId}`
    const [readError, started] = await kv.get(key, { type: "text" })
    if (readError) throw readError
    if (started) return
    const [error, workflowRun] = await startWorkflow("review", { runId: payload.runId })
    if (error) throw error
    const [writeError] = await kv.set(key, workflowRun.id)
    if (writeError) throw writeError
  },
})
