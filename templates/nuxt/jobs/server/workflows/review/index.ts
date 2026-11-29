import { defineWorkflow } from "vite-hub/workflow"

import type { StepName } from "#shared/jobs"

export default defineWorkflow<{ runId: string }>({
  async handler({ payload, steps }) {
    let step: StepName = "checkout"
    let failure: { step: StepName, detail: string } | undefined
    try {
      const source = await steps.checkout(payload)
      step = "checks"
      const checked = await steps.checks(source)
      step = "report"
      await steps.report(checked)
    }
    catch (error) {
      failure = { step, detail: error instanceof Error ? error.message : String(error) }
    }
    return await steps.digest({ ...payload, failure })
  },
})
