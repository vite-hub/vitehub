import { runWithActiveCloudflareEnv, type CloudflareWorkerEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { hasRunFailedListeners } from "@vite-hub/runtime/internal/run-failed"

import { createWorkflowError } from "../errors.ts"
import { getCloudflareWorkflowBindingName } from "../integrations/cloudflare.ts"

import { createCloudflareConcurrencySlots } from "./cloudflare-concurrency-counter.ts"
import { fromCloudflareStartParams } from "./delay.ts"
import { resolveWorkflowStepOptions, runSerializedWorkflowHandler } from "./execute.ts"
import { emitWorkflowFailed } from "./run-failed.ts"
import { loadWorkflowDefinition, runWithWorkflowRuntimeEvent, setWorkflowRuntimeConfig, setWorkflowRuntimeRegistry } from "./state.ts"

import type { ResolvedWorkflowOptions, ResolvedWorkflowStepOptions, WorkflowDefinitionRegistry, WorkflowProviderStep } from "../types.ts"
import { workflowErrorDiagnostics } from "../error-diagnostics.ts"
import { isNonRetryableError } from "../errors.ts"

export interface CloudflareWorkflowEvent {
  id?: string
  instanceId?: string
  payload?: unknown
}

/**
 * The `step` of a Cloudflare Workflow.
 *
 * TODO(U3): pass the native attempt number to `step.do()`, and map `waitForEvent()` with its timeout and event types.
 */
export interface CloudflareWorkflowStep {
  do?: <TResult>(name: string, options: ResolvedWorkflowStepOptions, run: () => Promise<TResult>) => Promise<TResult>
  sleep?: (name: string, milliseconds: number) => Promise<void>
  sleepUntil?: (name: string, date: Date) => Promise<void>
  waitForEvent?: (name: string, options: { timeout?: string, type: string }) => Promise<{ payload?: unknown }>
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

function wrapCloudflareWorkflowStep(
  step: CloudflareWorkflowStep | undefined,
  createNonRetryableError: RunCloudflareWorkflowOptions["createNonRetryableError"],
  env: CloudflareWorkerEnv,
  runtimeEvent: () => unknown,
): WorkflowProviderStep | undefined {
  if (!step?.do || !step.sleep) return undefined
  const sleep = step.sleep
  return {
    async do<TResult>(name: string, options: ResolvedWorkflowStepOptions, run: (attempt: number) => Promise<TResult>): Promise<TResult> {
      return await step.do!(name, options, async () => await runWithActiveCloudflareEnv(env, async () => await runWithWorkflowRuntimeEvent(runtimeEvent(), async () => {
        try {
          return await run(1)
        }
        catch (error) {
          throw translateNonRetryableError(error, createNonRetryableError)
        }
      })))
    },
    sleep: async (name: string, milliseconds: number) => await sleep(name, milliseconds),
    ...(step.sleepUntil ? { sleepUntil: async (name: string, date: Date) => await step.sleepUntil!(name, date) } : {}),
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
      if (!step?.sleepUntil) throw createWorkflowError({ code: "WORKFLOW_OPERATION_UNSUPPORTED", details: { operation: "delay", provider: "cloudflare" } })
      await step.sleepUntil("vitehub-delay", new Date(startAt))
    }

    const id = event?.instanceId || event?.id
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
