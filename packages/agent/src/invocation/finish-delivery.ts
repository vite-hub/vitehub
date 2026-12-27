/**
 * Finish delivery effects of an Invocation: the finish and error hook events, the Channel message handle, the
 * delivery effect intents that finish effect providers return, and the durable failure fallback with its deadline.
 * Every intent must have a non-empty `kind`. A deadline aborts its operation when the timeout ends, and the error
 * it throws is not retryable.
 * This module does not decide when an Invocation finishes. The finish code in `finish.ts` does.
 */
import type {
  AgentRuntimeConfig,
  AgentFinishEvent,
  AgentChannelMessage,
  AgentChannelDeliveryEffectIntent,
  AgentChannelDeliveryFinishEffect,
  AgentFinishExtensions,
  AgentChannelDeliveryFinishEffectContext,
  AgentFinishHookEvent,
  AgentErrorHookEvent,
  AgentDefinition,
  AgentRuntimeContext,
  AgentRunInput,
  AgentHookObserverHooks,
} from "../types.ts"
import { type AgentInvocationContext, type InvocationRunContext, toTraceContext } from "./context.ts"
import { traceAgentInvocationError } from "../trace.ts"
import { channelMessageContextKey, channelDeliveryHandlers } from "../internal/channel-delivery-handlers.ts"
import {
  activeAgentChannel,
  channelMessageData,
  applyChannelDeliveryEffectIntents,
  callChannelMessageMethod,
  setChannelDeliverySupportContext,
} from "./channel-delivery.ts"
import { agentDiagnostics } from "../runtime-diagnostics.ts"
import {
  isDurableChatErrorFallbackEffect,
  getChatCapabilityOptions,
  getAgentChatContext,
  durableChatErrorFallbackTimeout,
  resolveDurableChatErrorFallbackIntents,
} from "../chat-trigger.ts"
import { createAgentInvocationExtensions } from "../capability-runtime.ts"
import type { ResolvedAgentFinishExtensionProvider } from "../capability-runtime.ts"
import { toAgentRunResult } from "../agent-output.ts"
import { createReplyDeliveryEffectIntent, createReactionDeliveryEffectIntent, createStatusDeliveryEffectIntent } from "../delivery-effects.ts"
import { agentErrorDetails, toAgentPublicError } from "../agent-error.ts"
import { asUnknownBoundary } from "../internal/runtime-type.ts"
import { agentWorkflowExecutionContextKey } from "../internal/workflow-execution.ts"
import { createAgentInvocationContextStore } from "../invocation-context.ts"
import { createFallbackAgentInvoker } from "../invoker.ts"
import { createResolvedRuntimeContext } from "./runtime-context.ts"

async function createChannelMessageHandle<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>,
  finish: AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS>,
): Promise<AgentChannelMessage | undefined> {
  const trigger = context.context.get("agent.trigger")
  if (!trigger?.channelId && context.context.get(channelMessageContextKey) === undefined) return
  const active = activeAgentChannel(context.channels, context.context, trigger?.channelId ? undefined : context.run)
  if (!active) return
  const data = await channelMessageData(active.channel, active.channelId, context.context)
  const delivery = createFinishDeliveryEffectContext(finish, context)
  const builtIn = {
    reaction: delivery.reaction,
    reply: delivery.reply,
    status: delivery.status,
  } satisfies Record<string, (input: never) => AgentChannelDeliveryEffectIntent>
  const calls: Record<string, (...args: unknown[]) => Promise<unknown>> = Object.create(null)
  for (const [name, create] of Object.entries(builtIn)) {
    if (!active.channel[channelDeliveryHandlers]?.[name]) continue
    calls[name] = async (input) => {
      // SAFETY: The typed handle passes the built-in method input for this intent kind.
      await applyChannelDeliveryEffectIntents(context, [create(input as never)], finish)
    }
  }
  for (const [name, method] of Object.entries(active.channel.message?.methods || {})) {
    calls[name] = async (...args) => await callChannelMessageMethod(context, active, name, method, data, args)
  }
  return Object.freeze({
    ...calls,
    channel: active.channelId,
    data,
    kind: active.channel.kind,
  })
}

function assertDeliveryEffectIntent(value: unknown): asserts value is AgentChannelDeliveryEffectIntent {
  // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
  if (!value || typeof value !== "object" || typeof (value as { kind?: unknown }).kind !== "string" || !(value as { kind: string }).kind.trim()) {
    throw agentDiagnostics.AGENT_R0434({ message: "[vitehub] Channel finish delivery effect resolvers must return an effect intent with a non-empty kind." })
  }
}

export function appendDeliveryEffectIntent(intents: AgentChannelDeliveryEffectIntent[], value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) appendDeliveryEffectIntent(intents, item)
    return
  }
  assertDeliveryEffectIntent(value)
  intents.push(value)
}

export async function resolveFinishDeliveryEffectIntents<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  providers: readonly AgentChannelDeliveryFinishEffect[],
  event: AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS>,
  context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>,
): Promise<AgentChannelDeliveryEffectIntent[]> {
  const intents: AgentChannelDeliveryEffectIntent[] = []
  const finishContext = createFinishDeliveryEffectContext(event, context)
  let firstError: unknown
  for (const provider of providers) {
    try {
      const intent = typeof provider === "function" ? await provider(finishContext, event) : provider
      if (!intent) continue
      appendDeliveryEffectIntent(intents, intent)
    }
    catch (error) {
      firstError ??= error
    }
  }
  if (firstError !== undefined) throw firstError
  return intents
}

interface DurableFailureDeadline {
  expiresAt: number
  timeout: number
}

export function createDurableFailureDeadline(timeout: number): DurableFailureDeadline {
  return { expiresAt: Date.now() + timeout, timeout }
}

function durableFailureTimeoutError(timeout: number): Error & { isRetryable: false } {
  return Object.assign(
    agentDiagnostics.AGENT_R0435({ message: `Durable chat error fallback delivery timed out after ${timeout}ms.` }),
    { isRetryable: false as const },
  )
}

export async function runWithinDurableFailureDeadline<T>(
  deadline: DurableFailureDeadline,
  operation: (abortSignal: AbortSignal) => Promise<T>,
  parentSignal?: AbortSignal,
): Promise<T> {
  const controller = new AbortController()
  const abortSignal = parentSignal ? AbortSignal.any([parentSignal, controller.signal]) : controller.signal
  const task = operation(abortSignal)
  let timeoutId: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      task,
      new Promise<never>((_resolve, reject) => {
        timeoutId = setTimeout(() => {
          const error = durableFailureTimeoutError(deadline.timeout)
          controller.abort(error)
          reject(error)
        }, Math.max(0, deadline.expiresAt - Date.now()))
      }),
    ])
  }
  finally {
    if (timeoutId) clearTimeout(timeoutId)
    void task.catch(() => undefined)
  }
}

export async function applyDurableFailureDeliveryEffects<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  providers: readonly AgentChannelDeliveryFinishEffect[],
  event: AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS>,
  context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>,
  deadline: DurableFailureDeadline,
): Promise<void> {
  const fallbackProviders = providers.filter(isDurableChatErrorFallbackEffect)
  const otherProviders = providers.filter(provider => !isDurableChatErrorFallbackEffect(provider))
  await runWithinDurableFailureDeadline(deadline, async (abortSignal) => {
    const deliveryContext = { ...context, input: { ...context.input, abortSignal } }
    for (const group of [fallbackProviders, otherProviders]) {
      const intents = await resolveFinishDeliveryEffectIntents(group, event, deliveryContext)
      for (const intent of intents) await applyChannelDeliveryEffectIntents(deliveryContext, [intent], event)
    }
  }, context.input.abortSignal)
}

export async function resolveDurableFailureFinishExtensions<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  event: Omit<AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS>, "extensions">,
  providers: ResolvedAgentFinishExtensionProvider[],
  deadline: DurableFailureDeadline,
): Promise<AgentFinishExtensions> {
  return await runWithinDurableFailureDeadline(
    deadline,
    // SAFETY: Finish extension providers accept the erased AgentFinishEvent shape without generics.
    async () => await createAgentInvocationExtensions(event as never, providers),
  )
}

function createFinishDeliveryEffectContext<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  event: AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS>,
  context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>,
): AgentChannelDeliveryFinishEffectContext<TRuntimeConfig, CALL_OPTIONS> {
  const result = event.result === undefined ? undefined : toAgentRunResult(event.result)
  const active = activeAgentChannel(context.channels, context.context, context.run)
  const reply: AgentChannelDeliveryFinishEffectContext<TRuntimeConfig, CALL_OPTIONS>["reply"] = (input, options = {}) => {
    const inputArtifacts = typeof input === "object" && input !== null && "artifacts" in input
      ? input.artifacts
      : undefined
    return createReplyDeliveryEffectIntent(input, {
      ...options,
      artifacts: options.artifacts ?? inputArtifacts ?? result?.artifacts,
    })
  }
  return {
    ...context.runtimeContext,
    ...(active ? { channel: active.channel } : {}),
    context: context.context,
    ...(event.error !== undefined ? { error: event.error } : {}),
    ...(event.errorMessage !== undefined ? { errorMessage: event.errorMessage } : {}),
    event,
    extensions: event.extensions,
    input: context.input,
    invocation: event.invocation,
    invoker: context.invoker,
    ...(event.result !== undefined ? { output: event.result } : {}),
    reaction: createReactionDeliveryEffectIntent,
    reply,
    ...(result !== undefined ? { result } : {}),
    request: context.runtimeContext.request,
    run: context.run,
    status: createStatusDeliveryEffectIntent,
    ...(event.text !== undefined ? { text: event.text } : {}),
    workspace: context.workspace,
  }
}

export async function createAgentFinishHookEvent<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  event: AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS>,
  context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>,
): Promise<AgentFinishHookEvent<TRuntimeConfig, CALL_OPTIONS>> {
  const delivery = createFinishDeliveryEffectContext(event, context)
  const { error: _error, errorMessage: _errorMessage, ...finishEvent } = event
  return {
    ...finishEvent,
    message: await createChannelMessageHandle(context, event),
    reaction: delivery.reaction,
    reply: delivery.reply,
    status: delivery.status,
  }
}

export async function createAgentErrorHookEvent<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  event: AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS>,
  context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>,
): Promise<AgentErrorHookEvent<TRuntimeConfig, CALL_OPTIONS>> {
  const delivery = createFinishDeliveryEffectContext(event, context)
  const { result: _result, text: _text, ...errorEvent } = event
  return {
    ...errorEvent,
    error: errorEvent.error,
    errorMessage: errorEvent.errorMessage ?? agentErrorDetails(errorEvent.error).message,
    message: await createChannelMessageHandle(context, event),
    publicError: toAgentPublicError(errorEvent.error, "http"),
    reaction: delivery.reaction,
    reply: delivery.reply,
    status: delivery.status,
  }
}

export function activeFinishDeliveryEffectProviders<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>,
  event: AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS>,
): AgentChannelDeliveryFinishEffect[] {
  if (!context.finishDeliveryEffectProviders.length) return []
  const active = createFinishDeliveryEffectContext(event, context)
  return context.finishDeliveryEffectProviders.filter((provider) => {
    if (typeof provider !== "function" || !provider.active) return true
    return provider.active(active)
  })
}

export function provisionalFinishEvent<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>,
  eventBase: Omit<AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS>, "extensions">,
): AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS> {
  // SAFETY: The provisional finish event supplies a stub extensions getter until real extensions resolve.
  return {
    ...eventBase,
    // SAFETY: The empty getter stub satisfies AgentFinishExtensions before any finish extension runs.
    extensions: asUnknownBoundary({ get: () => undefined }) as AgentFinishExtensions,
  } as AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS>
}

export function hasTitleDeliveryEffectProvider(providers: readonly AgentChannelDeliveryFinishEffect[]): boolean {
  return providers.some((provider) => {
    if (typeof provider === "function") return provider.kind === "title"
    const effects = Array.isArray(provider) ? provider : [provider]
    return effects.some(effect => effect.kind === "title")
  })
}

export function hasDeferredFinishDeliveryEffectProvider(providers: readonly AgentChannelDeliveryFinishEffect[]): boolean {
  return providers.some(provider => typeof provider === "function" && (provider.kind === undefined || Boolean(provider.active)))
}

export async function prepareProvisionalTitleDeliverySupport<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>,
  eventBase: Omit<AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS>, "extensions">,
): Promise<AgentChannelDeliveryFinishEffect[]> {
  const activeDeliveryProviders = activeFinishDeliveryEffectProviders(context, provisionalFinishEvent(context, eventBase))
  if (!hasTitleDeliveryEffectProvider(activeDeliveryProviders)) return activeDeliveryProviders
  await setChannelDeliverySupportContext(context.channels, context.context, context.runtimeContext, context.input, context.run)
  return activeFinishDeliveryEffectProviders(context, provisionalFinishEvent(context, eventBase))
}

export async function deliverUnpreparedWorkflowFailure<TRuntimeConfig extends AgentRuntimeConfig, CALL_OPTIONS>(
  definition: AgentDefinition<TRuntimeConfig, CALL_OPTIONS> | undefined,
  context: AgentRuntimeContext<TRuntimeConfig>,
  input: AgentRunInput<CALL_OPTIONS>,
  error: unknown,
): Promise<void> {
  // SAFETY: Workflow execution tags the runtime context with this private symbol when active.
  if (!(context as AgentRuntimeContext & { [agentWorkflowExecutionContextKey]?: boolean })[agentWorkflowExecutionContextKey]) return
  const options = getChatCapabilityOptions(definition?.capabilities || [])
  if (!options) return
  const invocationContext = createAgentInvocationContextStore(input.context)
  const chat = getAgentChatContext(invocationContext)
  const channel = invocationContext.get("channel")
  if (!chat && !channel) return
  const invoker = createFallbackAgentInvoker(context.run)
  const timeout = durableChatErrorFallbackTimeout(options)
  const deadline = createDurableFailureDeadline(timeout)
  await runWithinDurableFailureDeadline(deadline, async (abortSignal) => {
    const intents = await resolveDurableChatErrorFallbackIntents(options, {
      error,
      history: input.messages || [],
      message: chat?.message || channel?.message || { text: "" },
      publicError: toAgentPublicError(error, "http"),
      run: context.run,
      toolResults: [],
    }, async resolution => await resolution)
    if (abortSignal.aborted || !intents.length) return
    // SAFETY: Unprepared workflow failure delivery passes the minimal invocation fields needed by channel effects.
    await applyChannelDeliveryEffectIntents({
      channels: definition?.channels,
      context: invocationContext,
      // SAFETY: Agent hooks conform to AgentHookObserverHooks for delivery effect observation.
      hooks: definition?.hooks as AgentHookObserverHooks | undefined,
      input: { ...input, abortSignal },
      invoker,
      run: context.run,
      runtimeContext: createResolvedRuntimeContext(context),
    } as never, intents)
  }, input.abortSignal)
}

export async function startInvocationCapabilities<TRuntimeConfig extends AgentRuntimeConfig, CALL_OPTIONS>(
  invocation: AgentInvocationContext<TRuntimeConfig, CALL_OPTIONS>,
  startCapabilities: () => Promise<AgentChannelDeliveryEffectIntent[]>,
) {
  try {
    if (invocation.messages.some(message => message.role === "user") && hasTitleDeliveryEffectProvider(invocation.finishDeliveryEffectProviders)) {
      await setChannelDeliverySupportContext(invocation.channels, invocation.context, invocation.runtimeContext, invocation.input, invocation.run)
    }
    invocation.startTask = (async () => {
      const deliveryEffectIntents = await startCapabilities()
      try {
        await applyChannelDeliveryEffectIntents(invocation, deliveryEffectIntents)
      }
      catch (error) {
        await traceAgentInvocationError(toTraceContext(invocation), error, { owner: "agent", phase: "delivery" })
      }
    })().catch(error => traceAgentInvocationError(toTraceContext(invocation), error, { owner: "vitehub", phase: "setup" }))
    invocation.runtimeContext.waitUntil?.(invocation.startTask)
  }
  catch (error) {
    await traceAgentInvocationError(toTraceContext(invocation), error, { owner: "vitehub", phase: "setup" })
  }
}
