import { defineWorkflow, type WorkflowProviderContext } from "vite-hub/workflow"

import type { StepName } from "#shared/jobs"

import type checkout from "./01.checkout"
import type checks from "./02.checks"
import type digest from "./04.digest"

interface Payload { runId: string }
type Source = Awaited<ReturnType<typeof checkout>>
type Checked = Awaited<ReturnType<typeof checks>>

interface ReviewSteps {
  checkout: (input: Payload) => Promise<Source>
  checks: (input: Source) => Promise<Checked>
  report: (input: Checked) => Promise<unknown>
  digest: (input: Payload & { failure?: { step: StepName, detail: string } }) => ReturnType<typeof digest>
}

async function review(payload: Payload, steps: ReviewSteps) {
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
}

async function checkoutStep(input: Payload) {
  "use step"
  const { default: checkout } = await import("./01.checkout")
  return await checkout(input)
}

async function checksStep(input: Source) {
  "use step"
  const { parseDuration } = await import("vite-hub/runtime")
  const { default: checks, timeout: checksTimeout } = await import("./02.checks")
  return await checks(input, { signal: AbortSignal.timeout(parseDuration(checksTimeout)) })
}
checksStep.maxRetries = 0

async function reportStep(input: Checked) {
  "use step"
  const { default: report } = await import("./03.report")
  return await report(input)
}

async function digestStep(input: Parameters<ReviewSteps["digest"]>[0]) {
  "use step"
  const { default: digest, retries } = await import("./04.digest")
  try {
    return await digest(input)
  }
  catch (error) {
    const { RetryableError } = await import("workflow")
    throw new RetryableError(error instanceof Error ? error.message : String(error), { retryAfter: retries.delay })
  }
}
digestStep.maxRetries = 3

async function durableReview({ payload }: WorkflowProviderContext<Payload>) {
  "use workflow"
  return await review(payload, { checkout: checkoutStep, checks: checksStep, report: reportStep, digest: digestStep })
}

export default defineWorkflow<Payload>({
  handler: async ({ payload, steps }) => await review(payload, steps),
  native: durableReview,
})
