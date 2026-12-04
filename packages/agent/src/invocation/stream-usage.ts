/**
 * Usage records of a streamed Invocation result: the record that is ready before the stream ends, the eager finish
 * extensions that enrich it, and the merge of usage fields from the source result and the streamed result.
 * Merges keep only defined, finite values and do not read pending promises.
 * This module does not resolve deferred usage and does not finish an Invocation.
 */
import type { AgentRunMetadata, AgentRuntimeConfig, AgentFinishEvent, AgentUsage } from "../types.ts"
import { usageRecordFromStreamChunk, resolveAgentUsageRecordDuringStream, resolveAgentUsageRecord, isAsyncIterable } from "../agent-output.ts"
import type { InvocationRunContext } from "./context.ts"
import { createAgentInvocationExtensions } from "../capability-runtime.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { isUIMessageStreamResult } from "../stream-output.ts"
import { cloneWithPropertyDescriptors, toReadableAsyncIterableStream } from "../internal/stream-result.ts"

function immediateAgentUsageRecord(
  value: unknown,
  run: Partial<AgentRunMetadata> | undefined,
): ReturnType<typeof usageRecordFromStreamChunk> {
  if (!value || typeof value !== "object") return
  // SAFETY: The runtime object guard establishes a record-shaped value for property inspection.
  const record = value as Record<string, unknown>
  // SAFETY: The runtime object guard establishes a record-shaped candidate before reading `then`.
  const isPending = (candidate: unknown): candidate is PromiseLike<unknown> =>
    Boolean(candidate && typeof candidate === "object" && typeof (candidate as Record<string, unknown>).then === "function")
  const usageRecord = record.usageRecord
  if (usageRecord && !isPending(usageRecord)) {
    const resolved = usageRecordFromStreamChunk({ type: "usage", usageRecord }, value, run)
    if (resolved) return resolved
  }
  for (const usage of [record.usage, record.totalUsage]) {
    if (usage && !isPending(usage)) {
      const resolved = usageRecordFromStreamChunk({ type: "finish", usage }, value, run)
      if (resolved) return resolved
    }
  }
  return immediateAgentUsageRecord(record.raw, run)
}

export function withEagerStreamUsageExtensions<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  stream: AsyncIterable<unknown>,
  context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>,
  result: unknown,
): AsyncIterable<unknown> {
  const providers = context.finishExtensionProviders.filter(provider => provider.eager)
  if (!providers.length) return stream
  return (async function* () {
    let extensionsRun = false
    let sourceCompleted = false
    // Finish extensions enrich the record they receive, so callers yield the returned record.
    const runExtensions = async (usageRecord: ReturnType<typeof usageRecordFromStreamChunk>) => {
      if (!usageRecord || extensionsRun) return usageRecord
      extensionsRun = true
      const usage = usageRecord ? { ...usageRecord } : undefined
      const eventBase = {
        input: context.input,
        invoker: context.invoker,
        invocation: {
          durationMs: Date.now() - context.startedAt,
          ...(context.run ? { run: context.run } : {}),
          ...(usage ? { usage } : {}),
        },
        result,
        runtime: context.runtimeContext,
        toolResults: [...context.toolResults],
      } satisfies Omit<AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS>, "extensions">
      // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
      await createAgentInvocationExtensions(eventBase as never, providers)
      return usage
    }

    try {
      for await (const chunk of stream) {
        const usageRecord = usageRecordFromStreamChunk(chunk, result)
        if (!usageRecord) {
          if (isRuntimeRecord(chunk) && chunk.type === "finish") {
            const fallbackUsage = await runExtensions(await resolveAgentUsageRecordDuringStream(result, context.run))
            if (fallbackUsage) yield { type: "usage", usageRecord: fallbackUsage }
          }
          yield chunk
          continue
        }
        const usage = { ...await runExtensions(usageRecord) }
        if (chunk && typeof chunk === "object") {
          const prototype = Object.getPrototypeOf(chunk)
          if (prototype !== Object.prototype && prototype !== null) {
            if (Object.isExtensible(chunk)) {
              try {
                Object.defineProperty(chunk, "usageRecord", {
                  configurable: true,
                  enumerable: true,
                  value: usage,
                  writable: true,
                })
                yield chunk
                continue
              }
              catch {
                // Preserve the custom chunk and emit the canonical record separately.
              }
            }
            yield chunk
            yield { type: "usage", usageRecord: usage }
            continue
          }
          yield { ...chunk, usageRecord: usage }
          continue
        }
        yield { type: "usage", usageRecord: usage }
      }
      sourceCompleted = true
    }
    catch (error) {
      if (!extensionsRun) {
        // Preserve source errors without waiting for unrelated provider promises.
        try {
          const usageRecord = immediateAgentUsageRecord(result, context.run)
          if (usageRecord) await runExtensions(usageRecord)
        }
        catch {
          // Preserve the original source error.
        }
      }
      throw error
    }
    finally {
      if (!extensionsRun) {
        const immediateUsage = !sourceCompleted && result && typeof result === "object" && "usageRecord" in result
          ? usageRecordFromStreamChunk({ type: "usage", usageRecord: result.usageRecord }, result, context.run)
          : undefined
        const usageRecord = immediateUsage ?? (sourceCompleted
          ? await resolveAgentUsageRecord(result, context.run)
          : undefined)
        // Consumer cancellation can close the source before a usage record is
        // available. Do not run finish extensions with undefined usage in that
        // case: finish hooks may perform side effects or reject cancellation.
        if (usageRecord) {
          const enrichedUsage = await runExtensions(usageRecord)
          if (sourceCompleted && enrichedUsage) yield { type: "usage", usageRecord: enrichedUsage }
        }
      }
    }
  })()
}

export function withEagerUiMessageStreamUsageExtensions<
  TRuntimeConfig extends AgentRuntimeConfig,
  CALL_OPTIONS,
>(
  rendered: unknown,
  context: InvocationRunContext<TRuntimeConfig, CALL_OPTIONS>,
): unknown {
  if (isUIMessageStreamResult(rendered)) {
    // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
    const toUIMessageStream = rendered.toUIMessageStream as (...args: unknown[]) => ReadableStream<unknown>
    return cloneWithPropertyDescriptors(rendered, {
      toUIMessageStream: {
        configurable: true,
        enumerable: false,
        value: (...args: unknown[]) => toReadableAsyncIterableStream(withEagerStreamUsageExtensions(
          toReadableAsyncIterableStream(toUIMessageStream.apply(rendered, args)),
          context,
          rendered,
        )),
      },
    })
  }
  return isAsyncIterable(rendered)
    ? withEagerStreamUsageExtensions(rendered, context, rendered)
    : rendered
}

function definedObjectProperties(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object") return {}
  try {
    return Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(value))
      .filter(([, descriptor]) => descriptor.enumerable && "value" in descriptor && descriptor.value !== undefined)
      .map(([key, descriptor]) => [key, descriptor.value]))
  }
  catch {
    return {}
  }
}

export function definedObjectPropertiesWithInherited(value: unknown, keys: readonly string[]): Record<string, unknown> {
  const properties = definedObjectProperties(value)
  if (!value || typeof value !== "object") return properties
  for (const key of keys) {
    if (properties[key] !== undefined) continue
    try {
      if (!Reflect.has(value, key)) continue
      const property = Reflect.get(value, key)
      if (property !== undefined) properties[key] = property
    }
    catch {
      // Ignore provider getters that cannot be read during metadata normalization.
    }
  }
  return properties
}

export function normalizedAgentUsage(value: unknown): AgentUsage | undefined {
  if (!value || typeof value !== "object") return undefined
  try {
    if (typeof Reflect.get(value, "then") === "function") return undefined
  }
  catch {
    // Ignore provider then getters that cannot be read during usage normalization.
  }
  const usage: Record<string, unknown> = { ...definedObjectProperties(value) }
  for (const key of [
    "completion_token_details",
    "completion_tokens",
    "completionTokenDetails",
    "completionTokens",
    "details",
    "input_token_details",
    "input_tokens",
    "inputTokenDetails",
    "inputTokens",
    "output_token_details",
    "output_tokens",
    "outputTokenDetails",
    "outputTokens",
    "prompt_token_details",
    "prompt_tokens",
    "promptTokenDetails",
    "promptTokens",
    "raw",
    "tokens",
    "total_tokens",
    "totalTokens",
  ] as const) {
    if (usage[key] !== undefined) continue
    try {
      if (!Reflect.has(value, key)) continue
      const property = Reflect.get(value, key)
      if (property !== undefined) usage[key] = property
    }
    catch {
      // Ignore provider getters that cannot be read during usage normalization.
    }
  }
  // SAFETY: The canonical keys above construct the AgentUsage contract while omitting unreadable metadata.
  // doctor-disable-next-line typescript/evidence/no-widen-then-assert -- The loop above copies only the AgentUsage keys from the provider usage object, as the provider reports them.
  return usage as AgentUsage
}

export function mergedAgentUsageScalars(...values: (AgentUsage | undefined)[]): AgentUsage {
  const usage: AgentUsage = {}
  let latestComponentIndex = -1
  let latestTotalIndex = -1
  for (const [index, value] of values.entries()) {
    if (!value) continue
    for (const key of ["inputTokens", "outputTokens", "totalTokens"] as const) {
      const tokens = value[key]
      if (typeof tokens !== "number" || !Number.isFinite(tokens)) continue
      usage[key] = tokens
      if (key === "totalTokens") latestTotalIndex = index
      else latestComponentIndex = index
    }
    if (value.raw !== undefined) usage.raw = value.raw
  }
  if (latestComponentIndex > latestTotalIndex) {
    if (usage.inputTokens !== undefined && usage.outputTokens !== undefined) {
      usage.totalTokens = usage.inputTokens + usage.outputTokens
    }
    else {
      delete usage.totalTokens
    }
  }
  return usage
}

export function mergedFiniteNumberObjects(...values: unknown[]): Record<string, number> {
  const merged: Record<string, number> = {}
  for (const value of values) {
    for (const [key, item] of Object.entries(mergedReadableObjects(value))) {
      if (typeof item === "number" && Number.isFinite(item)) merged[key] = item
    }
  }
  return merged
}

export function mergedReadableObjects(...values: unknown[]): Record<string, unknown> {
  return Object.assign({}, ...values.map((value) => {
    const properties = definedObjectProperties(value)
    if (!value || typeof value !== "object") return properties
    let source: object | null = value
    while (source && source !== Object.prototype) {
      let descriptors: PropertyDescriptorMap
      try {
        descriptors = Object.getOwnPropertyDescriptors(source)
      }
      catch {
        descriptors = {}
      }
      for (const [key, descriptor] of Object.entries(descriptors)) {
        if (key === "constructor" || properties[key] !== undefined) continue
        if (!("get" in descriptor) && !(descriptor.enumerable && "value" in descriptor)) continue
        try {
          const property = Reflect.get(value, key)
          if (property !== undefined) properties[key] = property
        }
        catch {
          // Ignore provider detail getters that cannot be read during usage normalization.
        }
      }
      try {
        source = Object.getPrototypeOf(source)
      }
      catch {
        source = null
      }
    }
    return properties
  }))
}

export function mergedUsageRecords(...values: unknown[]): Record<string, unknown> {
  const keys = ["calls", "cost", "credentialSource", "latency", "model", "provider", "raw", "response", "run", "transport", "usage"] as const
  return Object.assign({}, ...values.map(value => definedObjectPropertiesWithInherited(value, keys)))
}

export function mergedUsageRecordMetadata(key: "credentialSource" | "latency" | "response" | "run", ...values: unknown[]): Record<string, unknown> {
  const keys = key === "credentialSource"
    ? ["label", "source"]
    : key === "latency"
      ? ["durationMs", "timeToFirstTokenMs", "tokensPerSecond"]
      : key === "response"
        ? ["finishReason", "id", "timestamp"]
        : ["annotations", "channelId", "messageId", "origin", "runId", "threadId"]
  const merged = Object.assign({}, ...values.map(value => definedObjectPropertiesWithInherited(value, keys)))
  if (key === "run") {
    const annotations = values.map(value => definedObjectPropertiesWithInherited(value, ["annotations"]).annotations)
    if (annotations.some(Boolean)) merged.annotations = mergedReadableObjects(...annotations)
  }
  return merged
}
