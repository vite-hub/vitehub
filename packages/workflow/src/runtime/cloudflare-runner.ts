import { runWithActiveCloudflareEnv, type CloudflareWorkerEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { hasRunFailedListeners } from "@vite-hub/runtime/internal/run-failed"

import { createWorkflowError } from "../errors.ts"
import { getCloudflareWorkflowBindingName } from "../integrations/cloudflare.ts"

import { createCloudflareConcurrencySlots } from "./cloudflare-concurrency-counter.ts"
import { fromCloudflareStartParams } from "./delay.ts"
import { resolveWorkflowStepOptions, runSerializedWorkflowHandler, toDurationMilliseconds } from "./execute.ts"
import { emitWorkflowFailed } from "./run-failed.ts"
import { loadWorkflowDefinition, runWithWorkflowRuntimeEvent, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "./state.ts"

import type { ResolvedWorkflowOptions, ResolvedWorkflowStepOptions, WorkflowDefinitionRegistry, WorkflowDuration, WorkflowProviderStep } from "../types.ts"
import { workflowErrorDiagnostics } from "../error-diagnostics.ts"
import { isNonRetryableError } from "../errors.ts"

export interface CloudflareWorkflowEvent {
  id?: string
  instanceId?: string
  payload?: unknown
  timestamp?: Date | number | string
}

/** The options of a native `step.do()`. They have the fields of ViteHub step options, with durations in milliseconds. */
export interface CloudflareStepConfig {
  retries: { backoff: "constant" | "exponential" | "linear", delay: number, limit: number }
  timeout?: number
}

/** The event that a native `step.waitForEvent()` returns. */
export interface CloudflareReceivedEvent {
  payload?: unknown
  timestamp?: Date | number | string
  type?: string
}

/**
 * The native `step` of a Cloudflare `WorkflowEntrypoint`. The wrapper below maps the ViteHub step options onto it.
 * `context.attempt` counts the attempts of a step from 1.
 */
export interface CloudflareWorkflowStep {
  do?: <TResult>(name: string, config: CloudflareStepConfig, run: (context?: { attempt?: number }) => Promise<TResult>) => Promise<TResult>
  sleep?: (name: string, milliseconds: number) => Promise<void>
  sleepUntil?: (name: string, date: Date) => Promise<void>
  waitForEvent?: (name: string, options: { timeout: number, type: string }) => Promise<CloudflareReceivedEvent>
}

export interface RunCloudflareWorkflowOptions {
  config: false | ResolvedWorkflowOptions | undefined
  createNonRetryableError?: (error: Error) => Error
  env: CloudflareWorkerEnv
  event: CloudflareWorkflowEvent
  name: string
  registry: WorkflowDefinitionRegistry
  step?: CloudflareWorkflowStep
}

const cloudflareNonRetryableErrors = new WeakSet<object>()

function translateNonRetryableError(
  error: unknown,
  createNonRetryableError: RunCloudflareWorkflowOptions["createNonRetryableError"],
): unknown {
  if (!createNonRetryableError || !isNonRetryableError(error) || cloudflareNonRetryableErrors.has(error)) return error
  const translated = createNonRetryableError(error)
  cloudflareNonRetryableErrors.add(translated)
  return translated
}

const maxWaitMilliseconds = 365 * 86_400_000

function isCloudflareTimeout(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false
  const name: unknown = Reflect.get(error, "name")
  const message: unknown = Reflect.get(error, "message")
  return name === "WorkflowTimeoutError" || (typeof message === "string" && message.startsWith("WorkflowTimeoutError"))
}

function toMilliseconds(value: WorkflowDuration): number {
  // SAFETY: `resolveWorkflowStepOptions` accepted the durations of the options before they reach this function.
  return toDurationMilliseconds(value)!
}

const nativeTimeoutMarginMilliseconds = 1000

function toCloudflareStepConfig({ retries, timeout }: ResolvedWorkflowStepOptions): CloudflareStepConfig {
  return {
    retries: { backoff: retries.backoff, delay: toMilliseconds(retries.delay), limit: retries.limit },
    ...(timeout === undefined ? {} : { timeout: toMilliseconds(timeout) + nativeTimeoutMarginMilliseconds }),
  }
}

function wrapCloudflareWorkflowStep(
  step: CloudflareWorkflowStep | undefined,
  createNonRetryableError: RunCloudflareWorkflowOptions["createNonRetryableError"],
  env: CloudflareWorkerEnv,
  runtimeEvent: () => unknown,
): WorkflowProviderStep | undefined {
  if (!step?.do || !step.sleep) return undefined
  const { sleep } = step
  const native = step.do
  return {
    async do<TResult>(name: string, options: ResolvedWorkflowStepOptions, run: (attempt: number) => Promise<TResult>): Promise<TResult> {
      let calls = 0
      return await native(name, toCloudflareStepConfig(options), async context => await runWithActiveCloudflareEnv(env, async () => await runWithWorkflowRuntimeEvent(runtimeEvent(), async () => {
        calls++
        try {
          return await run(typeof context?.attempt === "number" ? context.attempt : calls)
        }
        catch (error) {
          throw translateNonRetryableError(error, createNonRetryableError)
        }
      })))
    },
    sleep: async (name: string, milliseconds: number) => await sleep(name, milliseconds),
    sleepUntil: async (name: string, date: Date) => date.getTime() > Date.now() && step.sleepUntil ? await step.sleepUntil(name, date) : await sleep(name, 0),
    ...(step.waitForEvent
      ? {
          async waitForEvent(name: string, { timeout, type }: { timeout?: number, type?: string }) {
            if (!type) throw workflowErrorDiagnostics.WORKFLOW_STEP_INVALID({ method: "waitForEvent", reason: "needs `type` on Cloudflare, because Cloudflare matches each event to a wait by its type." })
            try {
              const event = await step.waitForEvent!(name, { timeout: timeout ?? maxWaitMilliseconds, type })
              return { payload: event.payload, timestamp: new Date(event.timestamp ?? Date.now()), type: event.type ?? type }
            }
            catch (error) {
              if (isCloudflareTimeout(error)) return null
              throw error
            }
          },
        }
      : {}),
  }
}

export async function runCloudflareWorkflow({ config, createNonRetryableError, env, event, name, registry, step }: RunCloudflareWorkflowOptions): Promise<unknown> {
  setWorkflowRuntimeConfig(config)
  setWorkflowRuntimeRegistry(registry)
  let runtimeEvent: unknown
  const providerStep = wrapCloudflareWorkflowStep(step, createNonRetryableError, env, () => runtimeEvent)
  runtimeEvent = { env, step: providerStep }

  return await runWithActiveCloudflareEnv(env, async () => {
    const definition = await loadWorkflowDefinition(name)
    if (!definition) {
      throw workflowErrorDiagnostics.WORKFLOW_R0015({ message: `Missing workflow definition: ${name}` })
    }

    const { payload, startAt } = fromCloudflareStartParams(event?.payload)
    if (startAt !== undefined) {
      if (!providerStep?.sleepUntil) throw createWorkflowError({ code: "WORKFLOW_OPERATION_UNSUPPORTED", details: { operation: "delay", provider: "cloudflare" } })
      await providerStep.sleepUntil("vitehub-delay", new Date(startAt))
    }

    const id = event?.instanceId || event?.id
    const created = event?.timestamp === undefined ? undefined : new Date(event.timestamp)
    const timestamp = created && Number.isFinite(created.getTime()) ? created : undefined
    const binding = (config && config.driver === "cloudflare" && config.binding) || getCloudflareWorkflowBindingName(name)
    const slots = definition.concurrency === undefined || !providerStep?.do ? undefined : createCloudflareConcurrencySlots(env, name, id, binding)
    try {
      return await runWithWorkflowRuntimeEvent(runtimeEvent, () => runSerializedWorkflowHandler({
        id,
        name,
        payload,
        provider: "cloudflare",
        ...(slots ? { slots } : {}),
        step: providerStep,
        ...(timestamp ? { timestamp } : {}),
      }, definition))
    }
    catch (error) {
      if (id && hasRunFailedListeners() && !definition.internalAgentWorkflow && !definition.internalAgentInvocationRecovery) {
        try {
          if (providerStep?.do) {
            await providerStep.do("vitehub-notify-terminal-failure", resolveWorkflowStepOptions("vitehub-notify-terminal-failure", { retries: { limit: 0 } }), async () => {
              await emitWorkflowFailed(name, id, error, definition)
              return null
            })
          }
          else await emitWorkflowFailed(name, id, error, definition)
        }
        catch (notificationError) {
          console.error("[vitehub] Could not checkpoint the Workflow failure notification.", notificationError)
        }
      }
      throw translateNonRetryableError(error, createNonRetryableError)
    }
  })
}
