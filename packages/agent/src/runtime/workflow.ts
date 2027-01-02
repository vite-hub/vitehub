import { setWorkflowJournalName } from "../internal/workflow-journal-name.ts"
import { getActiveCloudflareEnv, getCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { createExecutionContext, getViteHubErrorShape } from "@vite-hub/runtime"

import { loadAgentHost } from "#vitehub/agent/registry"
import { channelsConsoleHost } from "../channels-console-host.ts"
import { agentDefinitionEnvIdentity } from "../internal/agent-definition-identity.ts"
import { agentHostCapabilities } from "../internal/host-capabilities.ts"
import { createAgentRuntimeContext } from "./context.ts"
import { workspaceAgentWithSourceRoot } from "../workspace-agent.ts"
import { decodeColocatedAgentSkills, withColocatedAgentSkills } from "../internal/colocated-agent-skills.ts"
import { loadAgentWorkflowModule, loadAgentWorkflowRuntimeStateModule, loadConfiguredAgentWorkflowCapabilities } from "../internal/workflow-runtime-loaders.ts"
import { agentInvocationRunId, agentInvocationWorkflowBinding } from "../invocation-context.ts"
import { markAgentInvocationCallerAbortSignal } from "../internal/invocation-input.ts"
import { agentInvocationRecoveryTasks } from "../internal/invocation-recovery.ts"
import { bindAgentInvocations, inheritedAgentInvocationClaim } from "../invocations.ts"
import { bytesToBase64 } from "@vite-hub/internal/base64"
import { cloneWorkflowJsonValue } from "../internal/workflow-portability.ts"
import { finalChannelOutputSelectedSymbol } from "../internal/final-channel-output.ts"
import { restoreResolvedAgentInvokerInput } from "../invoker.ts"
import { hasParsedAgentMessageMeta, restoreParsedAgentMessageMeta } from "../internal/message-meta.ts"
import type { AgentWorkflowPayloadFields } from "../invocation/workflow-binding.ts"
import { toAgentRunResult } from "../agent-output.ts"
import { readAgentErrorProperty, toAgentPublicError } from "../agent-error.ts"
import type { AgentChannelDeliveryWorkflowBinding } from "../internal/channel-delivery.ts"
import {
  agentChannelDeliveryWorkflowContextKey,
  isAgentChannelDeliveryWorkflowBinding,
  resumeAgentChannelDeliveryWorkflowOwnership,
  resumeWorkflowAgentChannelDelivery,
  withAgentChannelDelivery,
  withAgentChannelDeliveryOwnershipVerifier,
} from "../internal/channel-delivery.ts"
import { agentWorkflowExecutionContextKey, agentWorkflowLastAttemptContextKey } from "../internal/workflow-execution.ts"
import { markParsedAgentWorkflowInput } from "../internal/workflow-parsed-input.ts"
import { agentWorkflowRetryRegistrar } from "../internal/workflow-retry.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { isRepeatedStepInput } from "../internal/step-input.ts"

import type {
  AgentChannelDeliveryEventInput,
  AgentHostIdentity,
  AgentInput,
  AgentRunInput,
  AgentRunResult,
  AgentRuntimeConfig,
  AgentRuntimeContext,
  AgentRuntimeName,
  ResolvedAgentRuntimeContext,
} from "../types.ts"

import type { WorkflowDuration, WorkflowDriver, WorkflowStep } from "@vite-hub/workflow"
import { invariant } from "@vite-hub/internal/invariant"
import { agentDiagnostics } from "../runtime-diagnostics.ts"
export { workspaceAgentWithSourceRoot }

export function agentWithColocatedSkills<Agent>(agent: Agent, sources: Parameters<typeof decodeColocatedAgentSkills>[0]): Agent {
  return withColocatedAgentSkills(agent, decodeColocatedAgentSkills(sources))
}

export interface AgentWorkflowInvocationPayload<CALL_OPTIONS = unknown> extends AgentWorkflowPayloadFields<CALL_OPTIONS> {
  replayCapabilities?: "host" | "gmail"
  agentIdentity?: AgentHostIdentity
  runtime?: AgentRuntimeName
}

type AgentWorkflowDriver = WorkflowDriver | "netlify"

/** One Agent turn as its Workflow runs it: the fields of the run event, and the `step` of `run(event, step)`. */
export interface AgentWorkflowTurn<CALL_OPTIONS = unknown> {
  id?: string
  name: string
  payload: AgentWorkflowInvocationPayload<CALL_OPTIONS> | undefined
  /** The driver of the run. Defaults to the configured driver. */
  driver?: AgentWorkflowDriver
  /** No attempt follows this one, so an interrupted turn must end here. */
  lastAttempt?: boolean
  /** Invocation recovery needs it to check the run and to sleep between checks. */
  step?: Pick<WorkflowStep, "do" | "sleep">
}

function workflowRecoveryDelay(attempt: number): WorkflowDuration {
  if (attempt === 0) return "10 seconds"
  if (attempt === 1) return "30 seconds"
  if (attempt < 62) return "1 minute"
  return "30 minutes"
}

async function settleEndedChannelTurn(agent: unknown, runtimeContext: AgentRuntimeContext, binding: AgentChannelDeliveryWorkflowBinding): Promise<void> {
  let ownership: Awaited<ReturnType<typeof resumeAgentChannelDeliveryWorkflowOwnership>>
  try {
    ownership = await resumeAgentChannelDeliveryWorkflowOwnership(agent, runtimeContext, binding, { ownerEnded: true })
  } catch (error) {
    const code = readAgentErrorProperty(error, "code")
    if (code === "AGENT_R0798" || code === "AGENT_R0799") return
    throw error
  }
  if (ownership && !ownership.handedOff) await ownership.settle(ownership.settlementStatus ?? "failed")
}

async function reconcileAgentWorkflowInvocation<TRuntimeConfig extends AgentRuntimeConfig>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>>,
  step: Pick<WorkflowStep, "do" | "sleep">,
  runtimeContext: AgentRuntimeContext<TRuntimeConfig>,
  recovery: NonNullable<AgentWorkflowInvocationPayload["invocationRecovery"]>,
): Promise<void> {
  const invocations = agent && typeof agent === "object" && "invocations" in agent ? agent.invocations : undefined
  const journal = await bindAgentInvocations(
    invocations,
    {
      ...runtimeContext,
      run: { ...runtimeContext.run, runId: recovery.sourceRunId },
    },
    { agentName: recovery.agentName, deferClaim: true, executionMode: "workflow", terminalTakeover: true },
  )
  if (!journal && !recovery.channelDelivery) return
  const workflow = (await loadAgentWorkflowModule()).useWorkflow(recovery.workflowName)
  for (let attempt = 0; attempt < 107; attempt++) {
    await step.sleep("wait for the turn", workflowRecoveryDelay(attempt))
    const settled = await step.do("check the turn", async () => {
      try {
        const [error, run] = await workflow.get(recovery.runId)
        if (error) throw error
        if (run.status !== "cancelled" && run.status !== "completed" && run.status !== "failed") return false
        await journal?.finish(run.status, run.status === "failed" ? run.error : undefined)
        await Promise.all(agentInvocationRecoveryTasks(runtimeContext))
        if (run.status !== "completed" && recovery.channelDelivery) await settleEndedChannelTurn(agent, runtimeContext, recovery.channelDelivery)
        if (!journal || !invocations) return true
        const record = await invocations.getByRunId(recovery.sourceRunId, recovery.agentName)
        return record?.status === run.status
      } catch {
        return false
      }
    })
    if (settled) return
  }
}

export type AgentWorkflowRunner<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, CALL_OPTIONS = unknown> = (
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>>,
  context: AgentRuntimeContext<TRuntimeConfig>,
  input: AgentRunInput<CALL_OPTIONS>,
) => Promise<Response | AgentRunResult | unknown>

function agentRuntimeFromWorkflowProvider(provider: AgentWorkflowDriver): AgentRuntimeName {
  if (provider === "cloudflare") return "cloudflare-agents"
  if (provider === "vercel") return "vercel"
  return "unknown"
}

const unportableWorkflowValue = Symbol("vitehub.agent.unportable-workflow-value")

function isJsonWorkflowValue(value: unknown, seen = new WeakSet<object>()): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true
  if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0)
  if (!value || typeof value !== "object" || seen.has(value)) return false
  if (Reflect.ownKeys(value).some((key) => typeof key === "symbol")) return false
  seen.add(value)
  let portable = false
  if (Array.isArray(value)) {
    portable =
      value.length === Object.keys(value).length &&
      Array.from(
        { length: value.length },
        (_, index) => Object.hasOwn(value, index) && value[index] !== undefined && isJsonWorkflowValue(value[index], seen),
      ).every(Boolean)
  } else if (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) {
    portable = Object.values(value).every((item) => item !== undefined && isJsonWorkflowValue(item, seen))
  }
  seen.delete(value)
  return portable
}

function jsonWorkflowValue(value: unknown): unknown | typeof unportableWorkflowValue {
  try {
    const cloned = cloneWorkflowJsonValue(value, { omitUndefinedObjectProperties: false })
    if (!isJsonWorkflowValue(cloned)) return unportableWorkflowValue
    const serialized = JSON.stringify(cloned)
    return serialized === undefined ? unportableWorkflowValue : JSON.parse(serialized)
  } catch {
    return unportableWorkflowValue
  }
}

function unsupportedWorkflowResult(): never {
  const error = Object.assign(
    agentDiagnostics.AGENT_R0744({ message: "Agent Workflow results must contain only JSON-compatible values." }),
    { isRetryable: false as const },
  )
  throw error
}

function nonRetryableAgentWorkflowError(error: unknown): unknown {
  if (readAgentErrorProperty(error, "isRetryable") === false) return error
  const nestedNonRetryable =
    error instanceof AggregateError &&
    error.errors.some((candidate) => readAgentErrorProperty(nonRetryableAgentWorkflowError(candidate), "isRetryable") === false)
  const code = getViteHubErrorShape(error)?.code
  const publicError = toAgentPublicError(error, "invocation")
  const terminalProvider = publicError.code === "PROVIDER_AUTHENTICATION_FAILED" || publicError.code === "PROVIDER_QUOTA_EXHAUSTED"
  const retry = readAgentErrorProperty(error, "name") === "AI_RetryError" ? readAgentErrorProperty(error, "lastError") : error
  const exhaustedProviderRetries = retry !== error
  const name = readAgentErrorProperty(retry, "name")
  const status = readAgentErrorProperty(retry, "statusCode")
  const permanentProviderRequest =
    name === "AI_LoadAPIKeyError" ||
    (name === "AI_APICallError" && typeof status === "number" && status >= 400 && status < 500 && ![408, 409, 425, 429].includes(status))
  const exhaustedOutput = code === "AGENT_OUTPUT_INVALID_JSON" || code === "AGENT_OUTPUT_SCHEMA_INVALID" || name === "AI_NoObjectGeneratedError"
  if (!nestedNonRetryable && !terminalProvider && !permanentProviderRequest && !exhaustedProviderRetries && !exhaustedOutput) return error

  const value = error instanceof Error ? error : agentDiagnostics.AGENT_R0745({ message: String(error), cause: error })
  try {
    Object.defineProperty(value, "isRetryable", { configurable: true, value: false })
    return value
  } catch {
    return Object.assign(agentDiagnostics.AGENT_R0746({ message: value.message, cause: value }), {
      isRetryable: false as const,
    })
  }
}

function isTextResponseMediaType(mediaType: string): boolean {
  return mediaType.toLowerCase().startsWith("text/") || /^(?:application\/(?:[^;]+\+)?(?:json|xml|yaml|javascript)|image\/svg\+xml)(?:;|$)/i.test(mediaType)
}

function isDateValue(value: unknown): value is Date {
  try {
    Date.prototype.getTime.call(value)
    return true
  } catch {
    return false
  }
}

function portableWorkflowValue(value: unknown, seen = new WeakMap<object, unknown>()): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value
  if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0) ? value : unportableWorkflowValue
  if (!value || typeof value !== "object") return unportableWorkflowValue
  if (value instanceof Map || value instanceof Set || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return unportableWorkflowValue
  if (value instanceof Date || isDateValue(value)) return unportableWorkflowValue
  if (seen.has(value)) return unportableWorkflowValue
  if (Array.isArray(value)) {
    const projected: unknown[] = []
    seen.set(value, projected)
    for (const item of value) {
      const portable = portableWorkflowValue(item, seen)
      projected.push(portable === unportableWorkflowValue ? undefined : portable)
    }
    seen.delete(value)
    return projected
  }

  const projected: Record<string, unknown> = {}
  seen.set(value, projected)
  for (const [key, item] of Object.entries(value)) {
    const portable = portableWorkflowValue(item, seen)
    if (portable !== unportableWorkflowValue) projected[key] = portable
  }
  seen.delete(value)
  return Object.keys(projected).length || Object.keys(value).length === 0 ? projected : unportableWorkflowValue
}

function stepRuntimeContexts(result: unknown): unknown[] {
  return isRuntimeRecord(result) && isRuntimeRecord(result.raw) && Array.isArray(result.raw.steps)
    ? result.raw.steps.map(step => isRuntimeRecord(step) ? step.runtimeContext : undefined)
    : []
}

function dropRepeatedStepInput(result: unknown, projected: unknown): void {
  const sources = stepRuntimeContexts(result)
  for (const [index, runtimeContext] of stepRuntimeContexts(projected).entries()) {
    const source = sources[index]
    if (isRuntimeRecord(runtimeContext) && isRuntimeRecord(source) && isRepeatedStepInput(source.input)) delete runtimeContext.input
  }
}

async function portableWorkflowResult(result: unknown): Promise<unknown> {
  try {
    if (result instanceof Response) {
      const headers = Array.from(result.headers)
      const mediaType = result.headers.get("content-type") || "application/octet-stream"
      const bytes = new Uint8Array(await result.arrayBuffer())
      const responseResult: AgentRunResult = {
        raw: {
          body: { data: bytesToBase64(bytes), encoding: "base64", mediaType },
          headers,
          status: result.status,
          statusText: result.statusText,
        },
      }
      if (isTextResponseMediaType(mediaType)) responseResult.text = new TextDecoder().decode(bytes)
      return responseResult
    }
    const jsonResult = jsonWorkflowValue(result)
    if (jsonResult !== unportableWorkflowValue) {
      dropRepeatedStepInput(result, jsonResult)
      return jsonResult
    }
    const agentResultKeys = ["artifacts", "finishReason", "raw", "text", "usage", "usageRecord", "warnings"]
    const providerResultMarkerKeys = ["_output", "content", "output", "provider", "steps", "totalUsage"]
    const aiSdkTextResultMarkerKeys = ["_output", "steps", "totalUsage"]
    const providerResultKeys = [...providerResultMarkerKeys, "initialResponseMessages", "stoppedBy"]
    const normalizedAgentResultKeys = ["finishReason", "raw", "text", "usage", "usageRecord", "warnings"]
    const isAiSdkTextResult = typeof result === "object" && result !== null
      && Object.hasOwn(result, "initialResponseMessages")
      && aiSdkTextResultMarkerKeys.every(key => Object.hasOwn(result, key))
    if (!result || typeof result !== "object" || (!agentResultKeys.some(key => Object.hasOwn(result, key)) && !isAiSdkTextResult)) unsupportedWorkflowResult()
    if (!Object.keys(result).every((key) => agentResultKeys.includes(key) || providerResultKeys.includes(key))) unsupportedWorkflowResult()
    if (Object.hasOwn(result, "initialResponseMessages")) {
      const prototype = Object.getPrototypeOf(result)
      const aiSdkTextResultGetterKeys = ["content", "finalStep", "text"]
      if (
        !aiSdkTextResultMarkerKeys.every((key) => Object.hasOwn(result, key)) ||
        !aiSdkTextResultGetterKeys.every((key) => typeof Object.getOwnPropertyDescriptor(prototype, key)?.get === "function")
      )
        unsupportedWorkflowResult()
    }
    const isSelectedStringOutput = Object.getOwnPropertyDescriptor(result, finalChannelOutputSelectedSymbol)?.value === true
      && typeof Object.getOwnPropertyDescriptor(result, "raw")?.value === "string"
    if (!isAiSdkTextResult && !isSelectedStringOutput && !providerResultMarkerKeys.some(key => Object.hasOwn(result, key)) && !normalizedAgentResultKeys.every(key => Object.hasOwn(result, key)))
      unsupportedWorkflowResult()
    const normalizedResult = toAgentRunResult(result)
    if (Object.hasOwn(result, "initialResponseMessages")) {
      const { initialResponseMessages: _initialResponseMessages, ...raw } = result as Record<string, unknown>
      normalizedResult.finishReason = (result as Record<string, unknown>).finishReason
      normalizedResult.raw = raw
      normalizedResult.warnings = (result as Record<string, unknown>).warnings
    }
    const source = Object.hasOwn(result, "raw") ? result : normalizedResult
    const projected = portableWorkflowValue(source)
    dropRepeatedStepInput(source, projected)
    const jsonProjected = jsonWorkflowValue(projected)
    if (jsonProjected !== unportableWorkflowValue) return jsonProjected
    const { raw: _raw, ...normalized } = toAgentRunResult(result)
    const portable = portableWorkflowValue(normalized)
    if (jsonWorkflowValue(portable) === unportableWorkflowValue) unsupportedWorkflowResult()
    return portable
  } catch (error) {
    if (error && typeof error === "object" && (error as { isRetryable?: unknown }).isRetryable === false) throw error
    unsupportedWorkflowResult()
  }
}

export async function runAgentWorkflowDefinition<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, CALL_OPTIONS = unknown>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>>,
  turn: AgentWorkflowTurn<CALL_OPTIONS>,
  runAgentInline: AgentWorkflowRunner<TRuntimeConfig, CALL_OPTIONS>,
): Promise<Response | AgentRunResult | unknown> {
  const payload = turn.payload || {}
  const { getWorkflowRuntimeConfig, getWorkflowRuntimeEvent } = await loadAgentWorkflowRuntimeStateModule()
  const config = getWorkflowRuntimeConfig()
  const context = { ...turn, driver: turn.driver ?? (config ? config.driver : "vercel") }
  const run = () => executeWorkflowTurn(agent, context, runAgentInline, getWorkflowRuntimeEvent())
  if (context.driver === "cloudflare" && context.step && !payload.invocationRecovery) {
    return await context.step.do("run agent turn", { timeout: "29 minutes" }, run)
  }
  return await run()
}

async function executeWorkflowTurn<TRuntimeConfig extends AgentRuntimeConfig, CALL_OPTIONS>(
  agent: AgentInput<AgentRuntimeContext<TRuntimeConfig>>,
  context: AgentWorkflowTurn<CALL_OPTIONS> & { driver: AgentWorkflowDriver },
  runAgentInline: AgentWorkflowRunner<TRuntimeConfig, CALL_OPTIONS>,
  event: unknown,
) {
  const payload = context.payload || {}
  const cloudflareEnv = context.driver === "cloudflare" ? getActiveCloudflareEnv() || getCloudflareEnv(event) : undefined
  const channelDeliveryBinding = payload.input?.context?.[agentChannelDeliveryWorkflowContextKey]
  const runId = isAgentChannelDeliveryWorkflowBinding(channelDeliveryBinding) ? payload.run?.runId || context.id : context.id || payload.run?.runId
  const backgroundTasks: Promise<unknown>[] = []
  const workflowRetryTasks: Promise<unknown>[] = []
  // SAFETY: The workflow payload's runtimeConfig was serialized from the same generic Agent runtime definition.
  const runtimeConfig = (payload.runtimeConfig ?? {}) as TRuntimeConfig
  const runtimeInput: Omit<AgentRuntimeContext<TRuntimeConfig>, "memo"> & { memo?: AgentRuntimeContext<TRuntimeConfig>["memo"] } = {
    runtime: payload.runtime || agentRuntimeFromWorkflowProvider(context.driver),
    runtimeConfig,
    waitUntil(promise: Promise<unknown>) {
      backgroundTasks.push(Promise.resolve(promise).catch(() => undefined))
    },
  }
  if (payload.agentIdentity) runtimeInput.agentIdentity = payload.agentIdentity
  let capabilities = await loadConfiguredAgentWorkflowCapabilities(payload.capabilities)
  if (payload.replayCapabilities) {
    await loadAgentHost()
    const identity = payload.replayCapabilities === "gmail" && agentDefinitionEnvIdentity(agent, payload.agentIdentity)
    const channelCapabilities = identity ? channelsConsoleHost()?.options(identity.name, cloudflareEnv).capabilities : undefined
    capabilities = { ...agentHostCapabilities(), ...channelCapabilities, ...capabilities }
  }
  if (Object.keys(capabilities).length) runtimeInput.capabilities = capabilities
  if (cloudflareEnv) runtimeInput.cloudflare = { env: cloudflareEnv }
  if (payload.requestUrl) runtimeInput.request = new Request(payload.requestUrl)
  if (runId) runtimeInput.run = { origin: `workflow:${context.driver}`, ...payload.run, runId }
  if (payload.trace) runtimeInput.trace = payload.trace
  // SAFETY: runtimeConfig was normalized to TRuntimeConfig above before the Runtime boundary completes the context.
  let runtimeContext = createExecutionContext({
    ...createAgentRuntimeContext<TRuntimeConfig>(runtimeInput),
    runtimeConfig,
  }) as ResolvedAgentRuntimeContext<TRuntimeConfig>
  if (payload.journalAgentName) setWorkflowJournalName(runtimeContext, agent, payload.journalAgentName)
  if (payload.run?.runId && payload.run.runId !== runId) {
    Object.defineProperty(runtimeContext, agentInvocationRunId, {
      enumerable: true,
      value: payload.run.runId,
    })
  }

  if (payload.invocationClaimToken) {
    Object.defineProperty(runtimeContext, agentInvocationWorkflowBinding, { enumerable: true, value: { name: context.name, provider: context.driver, id: context.id } })
    Object.defineProperty(runtimeContext, inheritedAgentInvocationClaim, { enumerable: true, value: payload.invocationClaimToken })
  }

  Object.defineProperty(runtimeContext, agentWorkflowExecutionContextKey, {
    enumerable: true,
    value: true,
  })
  if (context.lastAttempt) Object.defineProperty(runtimeContext, agentWorkflowLastAttemptContextKey, { enumerable: true, value: true })
  Object.defineProperty(runtimeContext, agentWorkflowRetryRegistrar, {
    enumerable: false,
    value(promise: Promise<unknown>) {
      workflowRetryTasks.push(promise)
    },
  })

  if (payload.invocationRecovery) {
    invariant(context.step, "the recovery Workflow passes the step of run(event, step) to its Agent turn")
    await reconcileAgentWorkflowInvocation(agent, context.step, runtimeContext, payload.invocationRecovery)
    await Promise.all(workflowRetryTasks)
    return
  }

  const channelDelivery = isAgentChannelDeliveryWorkflowBinding(channelDeliveryBinding)
    ? await resumeWorkflowAgentChannelDelivery(agent as never, runtimeContext as never, channelDeliveryBinding)
    : undefined
  if (isAgentChannelDeliveryWorkflowBinding(channelDeliveryBinding) && !channelDelivery) {
    throw agentDiagnostics.AGENT_R0747({ message: `[vitehub] Durable Agent Channel delivery "${channelDeliveryBinding.deliveryId}" could not be resumed.` })
  }
  if (channelDelivery) runtimeContext = withAgentChannelDelivery(runtimeContext, channelDelivery)
  const channelOwnership = isAgentChannelDeliveryWorkflowBinding(channelDeliveryBinding)
    ? await resumeAgentChannelDeliveryWorkflowOwnership(agent, runtimeContext, channelDeliveryBinding)
    : undefined
  if (channelOwnership?.verify) runtimeContext = withAgentChannelDeliveryOwnershipVerifier(runtimeContext, channelOwnership.verify)
  const workflowInput = channelOwnership?.abortSignal
    ? {
        ...payload.input,
        abortSignal: payload.input?.abortSignal ? AbortSignal.any([payload.input.abortSignal, channelOwnership.abortSignal]) : channelOwnership.abortSignal,
      }
    : { ...payload.input }

  let channelDeliveryStatus: "completed" | "failed" = "failed"
  let channelDeliveryJournaled = !channelDelivery
  try {
    if (channelOwnership?.handedOff) return
    if (channelOwnership?.settlementStatus) {
      channelDeliveryStatus = channelOwnership.settlementStatus
      if (channelDelivery) {
        const settlementEvent: AgentChannelDeliveryEventInput = {
          type: channelDeliveryStatus,
          runId,
        }
        if (channelOwnership.settlementError) settlementEvent.error = channelOwnership.settlementError
        await channelDelivery.event(settlementEvent)
        channelDeliveryJournaled = true
      }
      return
    }
    if (channelDelivery) await channelDelivery.event({ type: "invocation.started", runId }).catch(() => undefined)
    // SAFETY: the Workflow payload preserves the originating Agent call options while crossing the portable runtime boundary.
    let restoredWorkflowInput = workflowInput as AgentRunInput<CALL_OPTIONS>
    if (channelOwnership?.restoreInput) restoredWorkflowInput = channelOwnership.restoreInput(restoredWorkflowInput)
    if (payload.parsedMessageMeta !== undefined) {
      restoredWorkflowInput = restoreParsedAgentMessageMeta(agent, restoredWorkflowInput, runtimeContext.run, payload.parsedMessageMeta)
    }
    const derivedInvokerNeedsResolution = payload.parsedMessageMeta?.derivedInvoker
      && !hasParsedAgentMessageMeta(agent, restoredWorkflowInput, runtimeContext.run)
    if (payload.resolvedInvokerReplay && !derivedInvokerNeedsResolution) {
      restoredWorkflowInput = restoreResolvedAgentInvokerInput(restoredWorkflowInput, payload.resolvedInvokerReplay)
    }
    if (payload.parsedInputData === true) {
      markParsedAgentWorkflowInput(restoredWorkflowInput, agent)
    }
    markAgentInvocationCallerAbortSignal(restoredWorkflowInput, payload.callerAbortSignal === true)
    const inlineResult = await runAgentInline(
      agent,
      runtimeContext,
      restoredWorkflowInput,
    )
    channelOwnership?.abortSignal?.throwIfAborted()
    const result = await portableWorkflowResult(inlineResult)
    await channelOwnership?.verify?.()
    channelDeliveryStatus = "completed"
    await channelOwnership?.checkpoint?.(channelDeliveryStatus)
    if (channelDelivery && !channelOwnership?.abortSignal?.aborted) {
      await channelDelivery.event({ type: "invocation.completed", runId }).catch(() => undefined)
      await channelDelivery.event({ type: "completed", runId })
      channelDeliveryJournaled = true
    }
    return result
  } catch (error) {
    if (channelDeliveryStatus === "completed") throw error
    await channelOwnership?.verify?.()
    await channelOwnership?.checkpoint?.(channelDeliveryStatus)
    if (channelDelivery && !channelOwnership?.abortSignal?.aborted) {
      await channelDelivery
        .event({
          error: error instanceof Error ? error.message : String(error),
          type: "invocation.failed",
          runId,
        })
        .catch(() => undefined)
      await channelDelivery
        .event({
          error: error instanceof Error ? error.message : String(error),
          type: "failed",
          runId,
        })
      channelDeliveryJournaled = true
    }
    throw nonRetryableAgentWorkflowError(error)
  } finally {
    while (backgroundTasks.length || agentInvocationRecoveryTasks(runtimeContext).length) {
      await Promise.allSettled([...backgroundTasks.splice(0), ...agentInvocationRecoveryTasks(runtimeContext)])
    }
    if (workflowRetryTasks.length) await Promise.all(workflowRetryTasks)
    if (channelDeliveryJournaled) {
      await channelOwnership?.settle(channelDeliveryStatus).catch((error) => {
        if (channelOwnership.retrySettlementFailures) throw error
      })
    } else {
      await channelOwnership?.releaseExecutionCustody?.()
    }
    if (workflowRetryTasks.length) await Promise.all(workflowRetryTasks)
  }
}
