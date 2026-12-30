/**
 * Channel delivery effects of an Invocation: replies, reactions, statuses, titles and Channel message methods.
 * Each effect intent goes to the handlers of the active Channel, with an ownership check and one trace event per effect.
 * An intent that no handler supports is traced and not sent. A dry run traces each effect and sends nothing.
 * This module does not decide which effects an Invocation makes.
 */
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { agentErrorMessage } from "../agent-error.ts"
import { agentChannelDeliveryTracker, agentChannelDeliveryOwnershipVerifier } from "../internal/channel-delivery.ts"
import { channelDeliveryHandlers, channelMessageContextKey } from "../internal/channel-delivery-handlers.ts"
import { parseStandardSchema } from "@vite-hub/internal/http-request"
import { isAsyncIterable } from "../agent-output.ts"
import {
  isMessageChannelTitleEffectIntent,
  prepareMessageChannelTitleDelivery,
  type MessageChannelTitleDeliveryAttempt,
  finishMessageChannelTitleDelivery,
  messageChannelTitleDeliveredContextKey,
} from "../internal/channels.ts"
import {
  messageChannelTitleSupportContextKey,
  channelHasCustomTitleEffect,
  messageChannelSupportsTitleEffect,
  messageChannelDeliveredReplyBody,
  messageChannelReplyBody,
} from "../internal/channel-delivery-support.ts"
import { registerMessageChannelDeferredReplyTrace } from "../internal/chat-finish-delivery.ts"
import { traceAgentChannelDeliveryEffect } from "../trace.ts"
import { runObservedAgentHook } from "../hooks.ts"
import type {
  AgentRuntimeConfig,
  AgentChannelDefinition,
  AgentChannelDeliveryEffectIntent,
  AgentChannelDeliveryEffectHandler,
  AgentInvocationContextStore,
  AgentChannelMessageMethod,
  AgentChannelMessageContext,
  AgentChannels,
  AgentRunMetadata,
  ResolvedAgentRuntimeContext,
  AgentRunInput,
  AgentFinishEvent,
} from "../types.ts"
import { type InvocationRunContext, toTraceContext } from "./context.ts"

function channelDeliveryEffectHandlers<TRuntimeConfig extends AgentRuntimeConfig>(
  channel: AgentChannelDefinition<TRuntimeConfig>,
  intent: Pick<AgentChannelDeliveryEffectIntent, "kind">,
): readonly AgentChannelDeliveryEffectHandler<TRuntimeConfig>[] {
  const method = channel.message?.methods?.[intent.kind]
  if (method) {
    return [async ({ effect, finish: _finish, ...context }) => {
      const message = await channelMessageData(
        channel,
        context.trigger?.channelId || channel.kind,
        context.context,
        context.context.get("agent.trigger") !== undefined,
      )
      await channelMessageMethodHandler(method)({ ...context, message }, channelMessageIntentInput(effect))
    }]
  }
  const handlers = channel[channelDeliveryHandlers]?.[intent.kind]
  if (!handlers) return []
  return typeof handlers === "function" ? [handlers] : [...handlers]
}

const parsedChannelMessageData = new WeakMap<AgentInvocationContextStore, {
  parsed: unknown
  raw: unknown
  schema: unknown
}>()

/** Read the trigger's message data and validate it with the Channel's `message.data` schema. */
export async function channelMessageData<TRuntimeConfig extends AgentRuntimeConfig>(
  channel: AgentChannelDefinition<TRuntimeConfig>,
  channelId: string,
  context: AgentInvocationContextStore,
  validateMissing = true,
): Promise<unknown> {
  const stored = context.get(channelMessageContextKey)
  const schema = channel.message?.data
  if (stored === undefined && !validateMissing) return
  if (!schema) return stored
  const cached = parsedChannelMessageData.get(context)
  if (cached && cached.schema === schema && Object.is(cached.raw, stored)) return cached.parsed
  const parsed = await parseStandardSchema(schema, stored, `Channel "${channelId}" message data`)
  parsedChannelMessageData.set(context, { parsed, raw: stored, schema })
  return parsed
}

function channelMessageMethodHandler<TRuntimeConfig extends AgentRuntimeConfig>(
  method: AgentChannelMessageMethod<TRuntimeConfig>,
): (context: AgentChannelMessageContext<TRuntimeConfig>, ...args: unknown[]) => unknown {
  // SAFETY: Message method arguments come from the typed handle or from a delivery intent for the same method name.
  return (typeof method === "function" ? method : method.handler) as (context: AgentChannelMessageContext<TRuntimeConfig>, ...args: unknown[]) => unknown
}

function channelMessageIntentInput(intent: AgentChannelDeliveryEffectIntent): unknown {
  if (intent.kind !== "reply" || !intent.artifacts?.length || isAsyncIterable(intent.payload)) return intent.payload
  if (typeof intent.payload === "string") return { artifacts: intent.artifacts, markdown: intent.payload }
  const input = isRuntimeRecord(intent.payload) ? { ...intent.payload } : {}
  input.artifacts = intent.artifacts
  return input
}

function channelMessageCallContent(name: string, args: readonly unknown[]): string {
  const text = args.map((arg) => {
    try {
      return JSON.stringify(arg) ?? String(arg)
    }
    catch {
      return String(arg)
    }
  }).join(", ")
  return `${name}(${text})`
}

export function activeAgentChannel<TRuntimeConfig extends AgentRuntimeConfig>(
  channels: AgentChannels<TRuntimeConfig> | undefined,
  context: AgentInvocationContextStore,
  run?: AgentRunMetadata,
): { channel: AgentChannelDefinition<TRuntimeConfig>, channelId: string, trigger: ViteHubAgentInvocationContextValues["agent.trigger"] | undefined } | undefined {
  const trigger = context.get("agent.trigger")
  const channelId = run?.channelId || trigger?.channelId
  const channel = channelId ? channels?.[channelId] : undefined
  return channel && channelId ? { channel, channelId, trigger } : undefined
}

export async function setChannelDeliverySupportContext<TRuntimeConfig extends AgentRuntimeConfig, CALL_OPTIONS>(
  channels: AgentChannels<TRuntimeConfig> | undefined,
  invocationContext: AgentInvocationContextStore,
  runtimeContext: ResolvedAgentRuntimeContext<TRuntimeConfig>,
  input: AgentRunInput<CALL_OPTIONS>,
  run?: AgentRunMetadata,
): Promise<void> {
  const active = activeAgentChannel(channels, invocationContext, run)
  if (!active) return
  if (!channelDeliveryEffectHandlers(active.channel, { kind: "title" }).length) {
    invocationContext.set(messageChannelTitleSupportContextKey, false, { overwrite: true })
    return
  }
  if (channelHasCustomTitleEffect(active.channel)) {
    invocationContext.set(messageChannelTitleSupportContextKey, true, { overwrite: true })
    return
  }
  const { runtimeConfig: _runtimeConfig, ...callbackContext } = runtimeContext
  const supported = await messageChannelSupportsTitleEffect({
    ...callbackContext,
    channel: active.channel,
    context: invocationContext,
    effect: { kind: "title" },
    input,
    request: runtimeContext.request,
    run,
    trigger: {
      channelId: active.channelId,
      ...(active.trigger?.id ? { id: active.trigger.id } : {}),
      ...(active.trigger?.name ? { name: active.trigger.name } : {}),
    },
  })
  invocationContext.set(messageChannelTitleSupportContextKey, supported, { overwrite: true })
}

export async function applyChannelDeliveryEffectIntents<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>,
  intents: readonly AgentChannelDeliveryEffectIntent[],
  finish?: AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS>,
): Promise<void> {
  if (!intents.length) return
  const active = activeAgentChannel(context.channels, context.context, context.run)
  const delivery = agentChannelDeliveryTracker(context.runtimeContext)
  const verifyOwnership = agentChannelDeliveryOwnershipVerifier(context.runtimeContext)

  for (const intent of intents) {
    const handlers = active ? channelDeliveryEffectHandlers(active.channel, intent) : []
    const metadata = {
      ...(active?.channelId ? { "channel.effect.channel": active.channelId } : {}),
      "channel.effect.intent": intent.intent,
      "channel.effect.kind": intent.kind,
      "channel.effect.supported": handlers.length > 0,
    }
    if (!active || !handlers.length) {
      await runObservedAgentHook(context.hooks, {
        ids: { channelId: active?.channelId, runId: context.run?.runId },
        metadata,
        name: "channel:delivery-effect",
        owner: "channel",
        phase: "effect",
      }, async () => {
        await traceAgentChannelDeliveryEffect(toTraceContext(context), intent, metadata)
      })
      continue
    }

    if (context.input.dryRun) {
      const recorded = await dryRunDeliveryIntent(intent)
      const traceMetadata: Record<string, unknown> = { ...metadata }
      if (recorded.kind !== "reply") {
        traceMetadata["channel.effect.content"] = channelMessageCallContent(recorded.kind, recorded.payload === undefined ? [] : [recorded.payload])
      }
      await traceAgentChannelDeliveryEffect(toTraceContext(context), recorded, {
        ...traceMetadata,
        "channel.effect.skipped": "dry-run",
      })
      continue
    }

    const titleDelivery = isMessageChannelTitleEffectIntent(intent)
      ? await prepareMessageChannelTitleDelivery(context.context, context.run, intent).catch(async (error) => {
          await traceAgentChannelDeliveryEffect(toTraceContext(context), intent, {
            ...metadata,
            "error.message": agentErrorMessage(error),
          })
          // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
          return { deliver: true } as MessageChannelTitleDeliveryAttempt
        })
      : undefined
    if (titleDelivery?.error) {
      await traceAgentChannelDeliveryEffect(toTraceContext(context), intent, {
        ...metadata,
        "error.message": agentErrorMessage(titleDelivery.error),
      })
    }
    if (titleDelivery && !titleDelivery.deliver) {
      await traceAgentChannelDeliveryEffect(toTraceContext(context), intent, {
        ...metadata,
        "channel.effect.skipped": titleDelivery.reason,
      })
      continue
    }

    let delivered = true
    for (const handler of handlers) {
      let streamedReplyContent = ""
      let streamedReplyContentTruncated = false
      const deliveredIntent = intent.kind === "reply" && isAsyncIterable(intent.payload)
        ? {
            ...intent,
            payload: {
              [Symbol.asyncIterator]() {
                // SAFETY: isAsyncIterable establishes the asserted stream contract above.
                const iterator = (intent.payload as AsyncIterable<string>)[Symbol.asyncIterator]()
                return {
                  async next() {
                    const result = await iterator.next()
                    if (result.done) return result
                    const chunk = result.value
                    if (streamedReplyContent.length < 16 * 1024) {
                      const remaining = 16 * 1024 - streamedReplyContent.length
                      streamedReplyContent += chunk.slice(0, remaining)
                      if (chunk.length > remaining) streamedReplyContentTruncated = true
                    }
                    else if (chunk.length > 0) streamedReplyContentTruncated = true
                    return result
                  },
                  async return() {
                    return await iterator.return?.() ?? { done: true, value: undefined }
                  },
                  async throw(error?: unknown) {
                    if (iterator.throw) return await iterator.throw(error)
                    throw error
                  },
                }
              },
            } satisfies AsyncIterable<string>,
          }
        : intent
      let handlerCompleted = false
      const deliveryEffectContext = {
        ...context.runtimeContext,
        channel: active.channel,
        context: context.context,
        effect: deliveredIntent,
        // SAFETY: Delivery effect hooks erase the finish event runtime config and call options generics.
        ...(finish ? { finish: finish as never } : {}),
        input: context.input,
        request: context.runtimeContext.request,
        run: context.run,
        trigger: {
          channelId: active.channelId,
          ...(active.trigger?.id ? { id: active.trigger.id } : {}),
          ...(active.trigger?.name ? { name: active.trigger.name } : {}),
        },
        workspace: context.workspace,
      }
      try {
        await verifyOwnership?.()
        try {
          await delivery?.event({ type: "outbound.started", runId: context.run?.runId })
        }
        catch {
          console.warn("[vitehub] Could not record Channel delivery start telemetry.")
        }
        await runObservedAgentHook(context.hooks, {
          ids: { channelId: active.channelId, runId: context.run?.runId },
          metadata,
          name: "channel:delivery-effect",
          owner: "channel",
          phase: "effect",
        }, async () => {
          await verifyOwnership?.()
          await handler(deliveryEffectContext)
          const deliveredContent = messageChannelDeliveredReplyBody(deliveryEffectContext)
            ?? (intent.kind === "reply" ? streamedReplyContent || messageChannelReplyBody({ effect: deliveredIntent }) : undefined)
          const deliveredContentTruncated = streamedReplyContentTruncated
            || (deliveredContent !== undefined && deliveredContent.length > 16 * 1024)
          const deferredTrace = intent.kind === "reply" && registerMessageChannelDeferredReplyTrace(deliveryEffectContext, async (capture) => {
            await traceAgentChannelDeliveryEffect(toTraceContext(context), deliveredIntent, {
              ...metadata,
              "channel.effect.content": capture.content,
              ...(capture.error ? { "error.message": capture.error } : {}),
              ...(capture.skipped ? { "channel.effect.skipped": capture.skipped } : {}),
              ...(capture.truncated ? { "vitehub.observation.truncated": true } : {}),
            })
          })
          if (!deferredTrace) {
            await traceAgentChannelDeliveryEffect(toTraceContext(context), deliveredIntent, {
              ...metadata,
              ...(deliveredContent !== undefined ? { "channel.effect.content": deliveredContent.slice(0, 16 * 1024) } : {}),
              ...(deliveredContentTruncated ? { "vitehub.observation.truncated": true } : {}),
            })
          }
        })
        handlerCompleted = true
      }
      catch (error) {
        delivered = false
        try {
          console.error(JSON.stringify({
            scope: "vitehub.channel.delivery",
            event: "outbound.failed",
            channelId: active.channelId.slice(0, 256),
            effect: intent.kind.slice(0, 256),
            intent: intent.intent?.slice(0, 256),
            runId: context.run?.runId.slice(0, 256),
            error: agentErrorMessage(error).slice(0, 2_000),
          }))
        }
        catch {
          console.warn("[vitehub] Channel delivery failed, and its detailed error could not be logged.")
        }
        try {
          await delivery?.event({ error: agentErrorMessage(error), type: "outbound.failed", runId: context.run?.runId })
        }
        catch {
          console.warn("[vitehub] Could not record Channel delivery failure telemetry.")
        }
        const deliveredContent = messageChannelDeliveredReplyBody(deliveryEffectContext)
          ?? (intent.kind === "reply" ? streamedReplyContent || messageChannelReplyBody({ effect: deliveredIntent }) : undefined)
        await traceAgentChannelDeliveryEffect(toTraceContext(context), deliveredIntent, {
          ...metadata,
          "error.message": agentErrorMessage(error),
          ...(deliveredContent !== undefined ? { "channel.effect.content": deliveredContent.slice(0, 16 * 1024) } : {}),
          ...(streamedReplyContentTruncated || (deliveredContent !== undefined && deliveredContent.length > 16 * 1024)
            ? { "vitehub.observation.truncated": true }
            : {}),
        })
      }
      if (handlerCompleted) {
        try {
          await delivery?.event({ type: "outbound.completed", runId: context.run?.runId })
        }
        catch {
          console.warn("[vitehub] Could not record Channel delivery completion telemetry.")
        }
      }
    }
    if (titleDelivery) {
      try {
        await finishMessageChannelTitleDelivery(titleDelivery, delivered, Boolean(finish))
      }
      catch (error) {
        await traceAgentChannelDeliveryEffect(toTraceContext(context), intent, {
          ...metadata,
          "error.message": agentErrorMessage(error),
        })
      }
    }
    if (titleDelivery && delivered) {
      context.context.set(messageChannelTitleDeliveredContextKey, true, { overwrite: true })
    }
  }
}

async function dryRunDeliveryIntent(intent: AgentChannelDeliveryEffectIntent): Promise<AgentChannelDeliveryEffectIntent> {
  if (!isAsyncIterable(intent.payload)) return intent
  let text = ""
  for await (const chunk of intent.payload) {
    if (typeof chunk === "string" && text.length < 16 * 1024) text += chunk.slice(0, 16 * 1024 - text.length)
  }
  return { ...intent, payload: text }
}

export async function callChannelMessageMethod<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>,
  active: { channel: AgentChannelDefinition<TRuntimeConfig>, channelId: string, trigger?: { id?: string, name?: string } },
  name: string,
  method: AgentChannelMessageMethod<TRuntimeConfig>,
  data: unknown,
  args: unknown[],
): Promise<unknown> {
  const read = typeof method !== "function"
  const traceIntent: AgentChannelDeliveryEffectIntent = { kind: name }
  const metadata = {
    "channel.effect.content": channelMessageCallContent(name, args),
    "channel.effect.kind": name,
    "channel.effect.supported": true,
    "channel.effect.read": read,
  }
  if (!read && context.input.dryRun) {
    await traceAgentChannelDeliveryEffect(toTraceContext(context), traceIntent, {
      ...metadata,
      "channel.effect.skipped": "dry-run",
    })
    return undefined
  }
  const { runtimeConfig: _runtimeConfig, ...callbackContext } = context.runtimeContext
  const messageContext: AgentChannelMessageContext<TRuntimeConfig> = {
    ...callbackContext,
    channel: active.channel,
    context: context.context,
    input: context.input,
    message: data,
    request: context.runtimeContext.request,
    run: context.run,
    trigger: {
      channelId: active.channelId,
      ...(active.trigger?.id ? { id: active.trigger.id } : {}),
      ...(active.trigger?.name ? { name: active.trigger.name } : {}),
    },
    workspace: context.workspace,
  }
  try {
    const result = await runObservedAgentHook(context.hooks, {
      ids: { channelId: active.channelId, runId: context.run?.runId },
      metadata: { "channel.effect.kind": name, "channel.effect.read": read },
      name: "channel:message",
      owner: "channel",
      phase: "message",
    }, async () => {
      if (!read) await agentChannelDeliveryOwnershipVerifier(context.runtimeContext)?.()
      return await channelMessageMethodHandler(method)(messageContext, ...args)
    })
    await traceAgentChannelDeliveryEffect(toTraceContext(context), traceIntent, metadata)
    return result
  }
  catch (error) {
    await traceAgentChannelDeliveryEffect(toTraceContext(context), traceIntent, {
      ...metadata,
      "error.message": agentErrorMessage(error),
    })
    throw error
  }
}
