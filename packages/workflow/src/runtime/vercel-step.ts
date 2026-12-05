/**
 * The `run(event, step)` arguments of a Workflow that runs on Vercel Workflow DevKit. The build
 * (`internal/vercel-step-transform.ts`) moves `run` into a `"use workflow"` function and turns each `step.do()` callback
 * into a `"use step"` function. This module runs in the DevKit workflow sandbox, which has no Node.js modules, so it
 * imports only `workflow` and keeps its own copy of the duration units. The step side is in `vercel-step-attempt.ts`.
 *
 * Events: each run has one hook, `vercelEventToken(runId)`, made at the start of the run. Events that come before
 * `waitForEvent()` wait in an inbox. DevKit replays hook events in order, so each replay gives the same events to the
 * same waits. A wait starts its timeout sleep only when no matching event is in the inbox.
 */
import { createHook, getWorkflowMetadata, sleep } from "workflow"

import type { WorkflowDuration, WorkflowEvent, WorkflowRunEvent, WorkflowStep, WorkflowStepContext, WorkflowStepOptions, WorkflowWaitForEventOptions } from "../types.ts"

/** The argument of a generated `"use workflow"` function. `startAt` delays the run until that time in milliseconds. */
export interface VercelRunInput {
  payload: unknown
  startAt?: number
}

/** The input that `step.do()` sends to a generated `"use step"` function. DevKit stores it with the step. */
export interface VercelStepInput {
  name: string
  options?: WorkflowStepOptions
  /** The values of `run` that the callback reads. The build lists them, because the step runs in another process. */
  captured: Record<string, unknown>
}

/** A generated `"use step"` function. In the workflow sandbox, DevKit replaces it with a proxy that queues the step. */
export type VercelStepFunction = (input: VercelStepInput) => Promise<unknown>

/** The hook token that receives the events of a run. `sendEvent(id, event)` resumes this token. */
export function vercelEventToken(runId: string): string {
  return `vitehub:event:${runId}`
}

const compiledSteps = new WeakMap<object, { captured: Record<string, unknown>, run: VercelStepFunction }>()

/** Marks a `step.do()` callback that the build compiled into the `"use step"` function `run`. */
export function compiledStep(run: VercelStepFunction, captured: Record<string, unknown>): (context: WorkflowStepContext) => Promise<unknown> {
  const callback = async () => {
    throw new Error("[vitehub] A compiled step callback runs only through step.do().")
  }
  compiledSteps.set(callback, { captured, run })
  return callback
}

const durationUnits: Record<string, number> = {
  second: 1_000,
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  week: 604_800_000,
  month: 2_592_000_000,
  year: 31_557_600_000,
}

function toMilliseconds(name: string, value: WorkflowDuration): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value
  const match = typeof value === "string" ? /^(\d+(?:\.\d+)?) (second|minute|hour|day|week|month|year)s?$/.exec(value) : null
  const unit = match?.[2] === undefined ? undefined : durationUnits[match[2]]
  if (match && unit !== undefined) return Number(match[1]) * unit
  throw new Error(`[vitehub] The duration of the Workflow step ${JSON.stringify(name)} is not valid: ${JSON.stringify(value)}. Use milliseconds or a string such as "30 seconds".`)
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

  return async (name: string, options: WorkflowWaitForEventOptions = {}): Promise<WorkflowEvent | null> => {
    let timedOut: Promise<boolean> | undefined
    for (;;) {
      const index = received.findIndex(event => options.type === undefined || event.type === options.type)
      if (index !== -1) return received.splice(index, 1)[0] ?? null
      if (options.timeout !== undefined) timedOut ??= sleep(toMilliseconds(name, options.timeout)).then(() => true)
      const next = arrival.then(() => false)
      if (await (timedOut ? Promise.race([next, timedOut]) : next)) return null
    }
  }
}

function createVercelStep(runId: string): WorkflowStep {
  const waitForEvent = createEventInbox(runId)

  async function stepDo<T>(name: string, ...args: [run: (context: WorkflowStepContext) => T | Promise<T>] | [options: WorkflowStepOptions, run: (context: WorkflowStepContext) => T | Promise<T>]): Promise<Awaited<T>> {
    const [options, run] = args.length === 1 ? [undefined, args[0]] : args
    const compiled = compiledSteps.get(run)
    if (!compiled) {
      throw new Error(`[vitehub] step.do(${JSON.stringify(name)}) got a callback that the build did not compile. On Vercel, call step.do() in the body of run() and write the callback there.`)
    }
    // SAFETY: The generated step function returns the result of the callback that the build compiled for this call.
    return await compiled.run({ captured: compiled.captured, name, ...(options === undefined ? {} : { options }) }) as Awaited<T>
  }

  return {
    do: stepDo,
    sleep: async (name, duration) => await sleep(toMilliseconds(name, duration)),
    sleepUntil: async (_name, date) => await sleep(date),
    // SAFETY: The payload type is the caller's claim about what `sendEvent()` sends, as on every host.
    waitForEvent: waitForEvent as WorkflowStep["waitForEvent"],
  }
}

/** Reads the run of a generated `"use workflow"` function and makes its `run(event, step)` arguments. */
export async function startVercelRun(input: VercelRunInput, name: string): Promise<{ event: WorkflowRunEvent, step: WorkflowStep }> {
  const metadata = getWorkflowMetadata()
  const step = createVercelStep(metadata.workflowRunId)
  if (typeof input.startAt === "number") await sleep(new Date(input.startAt))
  return { event: { id: metadata.workflowRunId, name, payload: input.payload, timestamp: metadata.workflowStartedAt }, step }
}
