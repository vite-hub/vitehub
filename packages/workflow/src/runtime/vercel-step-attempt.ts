/**
 * The body of each `"use step"` function that the build makes from a `step.do()` callback on Vercel. It runs in the
 * DevKit step handler, in Node.js. DevKit retries the step up to the `maxRetries` that the build reads from
 * `retries.limit`. This module adds the parts DevKit does not have: the delay and backoff between attempts, the
 * attempt timeout, and `NonRetryableError`.
 */
import { FatalError, getStepMetadata, RetryableError } from "workflow"

import { isNonRetryableError } from "../errors.ts"
import { resolveWorkflowStepOptions, runWorkflowStepAttempt, toWorkflowJson, workflowRetryDelay } from "./execute.ts"

import type { WorkflowJson, WorkflowStepContext } from "../types.ts"
import type { VercelStepInput } from "./vercel-step.ts"

function toFatalError(error: Error): FatalError {
  return Object.assign(new FatalError(error.message), { cause: error })
}

/** Runs one attempt of a `step.do()` callback, and tells DevKit when to retry it. */
export async function runVercelStep<T>(input: VercelStepInput, run: (context: WorkflowStepContext) => T | Promise<T>): Promise<WorkflowJson<Awaited<T>>> {
  let options: ReturnType<typeof resolveWorkflowStepOptions>
  try {
    options = resolveWorkflowStepOptions(input.name, input.options)
  }
  catch (error) {
    throw error instanceof Error ? toFatalError(error) : error
  }
  const { attempt, maxAttempts } = getStepMetadata()
  try {
    // SAFETY: `toWorkflowJson()` gives the result its JSON form, which `WorkflowJson<T>` describes.
    return toWorkflowJson(await runWorkflowStepAttempt(input.name, options.timeout, run, attempt)) as WorkflowJson<Awaited<T>>
  }
  catch (error) {
    if (FatalError.is(error)) throw error
    if (isNonRetryableError(error)) throw toFatalError(error)
    if (attempt >= maxAttempts || !(error instanceof Error)) throw error
    throw Object.assign(new RetryableError(error.message, { retryAfter: workflowRetryDelay(options.retries, attempt) }), { cause: error })
  }
}
