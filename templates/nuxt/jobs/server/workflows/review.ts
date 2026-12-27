import { defineWorkflow } from "vite-hub/workflow"

import type { StepName } from "#shared/jobs"

export default defineWorkflow<{ runId: string }>({
  async run(event, step) {
    const { payload } = event
    let stage: StepName = "checkout"
    let failure: { step: StepName, detail: string } | undefined
    try {
      const source = await step.do("checkout", async () => {
        const { default: checkout } = await import("../utils/review/checkout")
        return await checkout(payload)
      })
      stage = "checks"
      const checked = await step.do("checks", { retries: { limit: 0 }, timeout: "15 minutes" }, async (context) => {
        const { default: checks } = await import("../utils/review/checks")
        return await checks(source, context)
      })
      stage = "report"
      await step.do("report", async () => {
        const { default: report } = await import("../utils/review/report")
        return await report(checked)
      })
    }
    catch (error) {
      failure = { step: stage, detail: error instanceof Error ? error.message : String(error) }
    }
    return await step.do("digest", { retries: { limit: 3, delay: "40 seconds", backoff: "constant" }, timeout: "25 seconds" }, async () => {
      const { digest } = await import("../utils/digest")
      return await digest({ ...payload, failure })
    })
  },
})
