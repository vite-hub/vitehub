/**
 * The `run(event, step)` arguments of a Workflow that runs on Vercel Workflow DevKit. The build
 * (`internal/vercel-step-transform.ts`) moves `run` into a `"use workflow"` function and turns each `step.do()` callback
 * into a `"use step"` function. This module runs in the DevKit workflow sandbox, which has no Node.js modules, so it
 * imports only `workflow` and pure modules. The step side is in `vercel-step-attempt.ts`.
 *
 * Events: each run has one hook, `vercelEventToken(runId)`, made at the first suspension of the run. Events that come
 * before `waitForEvent()` wait in an inbox. DevKit replays hook events in order, so each replay gives the same events to the
 * same waits. A wait starts its timeout sleep only when no matching event is in the inbox.
 */
import { createHook, getWorkflowMetadata, sleep } from "workflow"

import { vercelEventToken } from "../integrations/vercel.ts"
import { createWorkflowStep } from "./execute.ts"

import type { ResolvedWorkflowStepOptions, WorkflowEvent, WorkflowRunEvent, WorkflowStep, WorkflowStepContext } from "../types.ts"

export { vercelEventToken }

/**
 * The argument of a generated `"use workflow"` function. `id` is the custom run ID of `start({ id })`. `startAt` delays
 * the run until that time in milliseconds.
 */
export interface VercelRunInput {
  id?: string
  payload: unknown
  startAt?: number
}

/** The input that `step.do()` sends to a generated `"use step"` function. DevKit stores it with the step. */
export interface VercelStepInput {
  name: string
  options: ResolvedWorkflowStepOptions
  /** The values of `run` that the callback reads. The build lists them, because the step runs in another process. */
  captured: Record<string, unknown>
}

/** A generated `"use step"` function. In the workflow sandbox, DevKit replaces it with a proxy that queues the step. */
export type VercelStepFunction = (input: VercelStepInput) => Promise<unknown>


const compiledSteps = new WeakMap<object, { captured: Record<string, unknown>, run: VercelStepFunction }>()

/** Marks a `step.do()` callback that the build compiled into the `"use step"` function `run`. */
export function compiledStep(run: VercelStepFunction, captured: Record<string, unknown>): (context: WorkflowStepContext) => Promise<unknown> {
  const callback = async () => {
    throw new Error("[vitehub] A compiled step callback runs only through step.do().")
  }
  compiledSteps.set(callback, { captured, run })
  return callback
}

function createEventInbox(runId: string) {
  const hook = createHook<WorkflowEvent>({ token: vercelEventToken(runId) })
  const received: WorkflowEvent[] = []
  let notify: () => void = () => {}
  let arrival = new Promise<void>((resolve) => {
    notify = resolve
  })
  void (async () => {
    for await (const event of hook) {
      received.push(event)
      const arrived = notify
      arrival = new Promise<void>((resolve) => {
        notify = resolve
      })
      arrived()
    }
  })()

  return async (_name: string, { timeout, type }: { timeout?: number, type?: string }): Promise<WorkflowEvent | null> => {
    let timedOut: Promise<boolean> | undefined
    for (;;) {
      const index = received.findIndex(event => event.type === type)
      if (index !== -1) return received.splice(index, 1)[0] ?? null
      if (timeout !== undefined) timedOut ??= sleep(timeout).then(() => true)
      const next = arrival.then(() => false)
      if (await (timedOut ? Promise.race([next, timedOut]) : next)) return null
    }
  }
}

function createVercelStep(runId: string): WorkflowStep {
  let compiled: { captured: Record<string, unknown>, run: VercelStepFunction } | undefined
  const shared = createWorkflowStep({
    do: async (name, options) => {
      const step = compiled
      if (!step) throw new Error(`[vitehub] step.do(${JSON.stringify(name)}) got a callback that the build did not compile. On Vercel, call step.do() in the body of run() and write the callback there.`)
      // SAFETY: The generated step function returns the result of the callback that the build compiled for this call.
      return await step.run({ captured: step.captured, name, options }) as never
    },
    sleep: async (_name, milliseconds) => await sleep(milliseconds),
    sleepUntil: async (_name, date) => await sleep(date),
    waitForEvent: createEventInbox(runId),
  }, { driver: "vercel" })
  const stepDo: WorkflowStep["do"] = async (name: string, ...args: [unknown] | [unknown, unknown]) => {
    const callback = args.at(-1)
    compiled = typeof callback === "function" ? compiledSteps.get(callback) : undefined
    // SAFETY: The arguments follow one of the overloads of `WorkflowStep.do`.
    return await (shared.do as (name: string, ...args: unknown[]) => Promise<never>)(name, ...args)
  }
  return { ...shared, do: stepDo }
}

/** Reads the run of a generated `"use workflow"` function and makes its `run(event, step)` arguments. */
export async function startVercelRun(input: VercelRunInput, name: string): Promise<{ event: WorkflowRunEvent, step: WorkflowStep }> {
  const metadata = getWorkflowMetadata()
  const step = createVercelStep(metadata.workflowRunId)
  if (typeof input.startAt === "number") await sleep(new Date(input.startAt))
  return { event: { id: input.id ?? metadata.workflowRunId, name, payload: input.payload, timestamp: metadata.workflowStartedAt }, step }
}
