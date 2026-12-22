import { expect, it, vi } from "vitest"
import { defineWorkflow, useWorkflow } from "../../workflow/src/index.ts"
import { resetOpenWorkflowRuntime } from "../../workflow/src/runtime/openworkflow.ts"
import { createOpenWorkflowWorker } from "../../workflow/src/runtime/openworkflow-worker.ts"
import { resetWorkflowRuntime, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "../../workflow/src/runtime/state.ts"
import { unwrap } from "../../workflow/test/unwrap.ts"
import { defineAgent, runAgentStep } from "../src/index.ts"

it("reuses the child checkpoint after replacing an OpenWorkflow worker", async () => {
  const run = vi.fn(async () => "ready")
  const child = defineAgent({ name: "reviewer", driver: { run }, runtime: false })
  const definition = defineWorkflow({
    async run(_event, step) {
      const result = await runAgentStep(step, "review", child, { prompt: "read" })
      return await step.do("publish", { retries: { limit: 1, delay: "1ms" } }, ({ attempt }) => {
        if (attempt === 1) throw new Error("offline")
        return result?.text
      })
    },
  })
  resetWorkflowRuntime()
  setWorkflowRuntimeConfig({ driver: "openworkflow", sqlite: { path: ":memory:" } })
  setWorkflowRuntimeRegistry({ review: async () => ({ default: definition }) })
  try {
    const handle = useWorkflow("review")
    const started = await unwrap(handle.start({}))
    for (let tick = 0; tick < 8; tick++) {
      const worker = await createOpenWorkflowWorker()
      try {
        await worker.tick()
      } finally {
        await worker.stop()
      }
      const current = await unwrap(handle.get(started.id))
      if (current.status === "completed") break
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    expect(await unwrap(handle.get(started.id))).toMatchObject({ status: "completed", result: "ready" })
    expect(run).toHaveBeenCalledOnce()
  } finally {
    await resetOpenWorkflowRuntime()
    resetWorkflowRuntime()
  }
})
