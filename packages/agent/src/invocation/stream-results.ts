/**
 * Stream results of an Invocation: wraps a Driver stream so that, after the caller reads it, the result carries the
 * streamed text, tool results and usage record. A wrapped result keeps the own and inherited properties of the
 * Driver result, and a `Response` passes through unchanged.
 * This module does not run finish hooks or delivery effects. The finish code in `finish.ts` does.
 */
import { filteredStreamText, hasNonAssistantContent, isNonAssistantText } from "../internal/output-content.ts"
import type { AgentToolStepItem, AgentRunResult, AgentUsageRecord, AgentUsage, MaybePromise, AgentToolSet } from "../types.ts"
import type { AgentMessagePhase, StreamEvent } from "../messages.ts"
import {
  combineCallRecords,
  toAgentStreamEvent,
  isAsyncIterable,
  toAgentRunResult,
  hasTraceableStreamResult,
  resolveAgentUsageRecord,
  agentToolStreamDefaults,
  appendLatestFinalText,
  usageRecordFromStreamChunk,
} from "../agent-output.ts"
import { completeUsageTotals, streamUsageAfterChunk } from "../internal/auxiliary-usage.ts"
import { isUIMessageStreamResult } from "../stream-output.ts"
import type { cancellableAsyncIterableSource } from "../stream-output.ts"
import { isRuntimeRecord, isRuntimeObject } from "../internal/runtime-type.ts"
import { cloneWithPropertyDescriptors } from "../internal/stream-result.ts"
import { invariant } from "@vite-hub/internal/invariant"
import {
  definedObjectPropertiesWithInherited,
  mergedUsageRecords,
  normalizedAgentUsage,
  mergedFiniteNumberObjects,
  mergedAgentUsageScalars,
  mergedReadableObjects,
  mergedUsageRecordMetadata,
} from "./stream-usage.ts"

export class AgentToolResults {
  readonly #results: AgentToolStepItem[] = []
  #streamIds: Set<string> | undefined = new Set()

  report(result: AgentToolStepItem): void {
    this.#streamIds = undefined
    const id = result.toolCallId ?? result.id
    if (id !== undefined && this.#results.some(candidate => (candidate.toolCallId ?? candidate.id) === id)) return
    this.#results.push(result)
  }

  collect(event: Extract<StreamEvent, { type: "tool-result" }>): void {
    if (event.error || this.#streamIds?.has(event.id)) return
    const result = { output: event.output, toolCallId: event.id, toolName: event.name }
    if (!this.#streamIds) return this.report(result)
    this.#streamIds.add(event.id)
    this.#results.push(result)
  }

  snapshot(): AgentToolStepItem[] {
    this.#streamIds = undefined
    return [...this.#results]
  }
}

export function agentToolResultStreamCollector(toolResults: AgentToolResults): (chunk: unknown) => void {
  const toolNames = new Map<string, string>()
  const textPhases = new Map<string, AgentMessagePhase | "hidden">()
  return (chunk) => {
    const event = toAgentStreamEvent(chunk, toolNames, textPhases)
    if (event?.type === "tool-result") toolResults.collect(event)
  }
}

export function withStreamResultProperties<T extends AsyncIterable<StreamEvent>>(stream: T, result: unknown): T {
  if (typeof stream !== "object" || stream === null || typeof result !== "object" || result === null) return stream
  Object.defineProperties(stream, Object.fromEntries(["usage", "usageRecord"].map(key => [key, {
    configurable: true,
    enumerable: true,
    // SAFETY: Agent definition normalization establishes the asserted internal Agent contract.
    get: () => (result as Record<string, unknown>)[key],
  }])))
  return stream
}

function resultWithStreamedText(result: unknown, text: string): unknown {
  if (!text || typeof result === "string") return result
  if (result && typeof result === "object" && !(result instanceof Response)) {
    const descriptor = Object.getOwnPropertyDescriptor(result, "text")
    const current = descriptor && "value" in descriptor ? descriptor.value : undefined
    if (typeof current === "string" && current) return result
    if (!Object.isExtensible(result)) {
      return { ...toAgentRunResultWithInheritedProperties(result), raw: result, text }
    }
    if (isAsyncIterable(result)) {
      try {
        Object.defineProperty(result, "text", {
          configurable: true,
          enumerable: true,
          value: text,
        })
        return result
      }
      catch {
        return { ...toAgentRunResultWithInheritedProperties(result), raw: result, text }
      }
    }
    return resultWithPreservedProperties(result, {
      text: {
        configurable: true,
        enumerable: true,
        value: text,
      },
    })
  }
  return { raw: result, text }
}

function toAgentRunResultWithInheritedProperties(result: unknown, readInherited = true): AgentRunResult {
  if (!result || typeof result !== "object") return toAgentRunResult(result)
  let normalized: AgentRunResult
  try {
    normalized = toAgentRunResult(result)
  }
  catch {
    normalized = { raw: result }
  }
  if (!readInherited) return normalized
  for (const key of ["artifacts", "finishReason", "text", "usage", "usageRecord", "warnings"] as const) {
    if (normalized[key] !== undefined || (key === "text" && hasNonAssistantContent(result))) continue
    try {
      if (!Reflect.has(result, key)) continue
      const value = Reflect.get(result, key)
      if (key === "text" && typeof value !== "string") continue
      // SAFETY: The key list is limited to writable AgentRunResult properties.
      normalized[key] = value as never
    }
    catch {
      // Ignore provider getters that cannot be read during result normalization.
    }
  }
  return normalized
}

export function resultWithUsageRecord(result: unknown, usageRecord: Extract<StreamEvent, { type: "usage" }>["usageRecord"] | undefined): unknown {
  if (!usageRecord || result instanceof Response) return result
  if (!result || typeof result !== "object") {
    return {
      raw: result,
      ...(typeof result === "string" && result ? { text: result } : {}),
      usage: usageRecord.usage,
      usageRecord,
    }
  }
  if (Object.isExtensible(result)) {
    try {
      // SAFETY: The extensibility check above permits assigning optional usage fields on this object.
      const record = result as { usage?: unknown, usageRecord?: unknown }
      record.usageRecord ??= usageRecord
      if (usageRecord.usage !== undefined) record.usage ??= usageRecord.usage
      return result
    }
    catch {
      // Fall through to a wrapper when an existing property cannot be assigned.
    }
  }
  const normalized = toAgentRunResultWithInheritedProperties(result)
  return {
    ...normalized,
    raw: result,
    usage: normalized.usage ?? usageRecord.usage,
    usageRecord: normalized.usageRecord ?? usageRecord,
  }
}

export function assignResolvedUsageRecord(result: unknown, usageRecord: AgentUsageRecord | undefined): void {
  if (!usageRecord || !result || typeof result !== "object" || result instanceof Response || !Object.isExtensible(result)) return
  try {
    const assignable = (property: "usage" | "usageRecord") => {
      const descriptor = Object.getOwnPropertyDescriptor(result, property)
      return !descriptor || ("value" in descriptor ? descriptor.writable === true : typeof descriptor.set === "function")
    }
    if (!assignable("usage") || !assignable("usageRecord")) return
    Reflect.set(result, "usageRecord", usageRecord)
    const currentUsage = Reflect.get(result, "usage")
    const replaceUsage = currentUsage === undefined
      || (typeof currentUsage === "object" && currentUsage !== null && typeof Reflect.get(currentUsage, "then") === "function")
    if (replaceUsage && usageRecord.usage) Reflect.set(result, "usage", usageRecord.usage)
  }
  catch {
    // The finish result still carries merged usage when the preserved result cannot be updated.
  }
}

export function nonBlockingPendingAsyncIterableSource(stream: AsyncIterable<unknown>): ReturnType<typeof cancellableAsyncIterableSource> & {
  settleCancellation: (reason?: unknown) => Promise<void>
} {
  let readableCancelTask: Promise<void> | undefined
  const readableReader = isRuntimeRecord(stream) && typeof stream.getReader === "function"
    // SAFETY: The runtime guard establishes the ReadableStream reader contract used below.
    ? stream.getReader() as ReadableStreamDefaultReader<unknown>
    : undefined
  const iterator: AsyncIterator<unknown> = readableReader
    ? {
        next: () => readableReader.read(),
        return(reason) {
          readableCancelTask ||= Promise.resolve(readableReader.cancel(reason))
            .finally(() => readableReader.releaseLock())
          void readableCancelTask.catch(() => {})
          return Promise.resolve({ done: true, value: undefined })
        },
      }
    : stream[Symbol.asyncIterator]()
  let cancelTask: Promise<void> | undefined
  let completed = false
  const cancel = (reason?: unknown): Promise<void> => {
    if (completed) return Promise.resolve()
    if (!cancelTask) {
      try {
        cancelTask = Promise.resolve(iterator.return?.(reason)).then(() => {})
      }
      catch (error) {
        cancelTask = Promise.reject(error)
      }
    }
    void cancelTask.catch(() => {})
    return Promise.resolve()
  }
  const settleCancellation = async (reason?: unknown) => {
    await cancel(reason)
    await cancelTask
    await readableCancelTask
  }
  return {
    cancel,
    get completed() {
      return completed
    },
    stream: {
      [Symbol.asyncIterator]() {
        return {
          async next() {
            const chunk = await iterator.next()
            if (chunk.done) {
              completed = true
              readableReader?.releaseLock()
              return { done: true, value: undefined }
            }
            return { done: false, value: chunk.value }
          },
          return(reason?: unknown) {
            void cancel(reason)
            return Promise.resolve({ done: true, value: undefined })
          },
        }
      },
    },
    settleCancellation,
  }
}

export function resultWithResolvedUsageRecord(result: unknown, usageRecord: AgentUsageRecord | undefined, replaceUsage = false): unknown {
  if (!usageRecord || result instanceof Response) return result
  if (!result || typeof result !== "object") return resultWithUsageRecord(result, usageRecord)
  const prototype = Object.getPrototypeOf(result)
  if (prototype !== Object.prototype && prototype !== null) {
    if (Object.isExtensible(result)) {
      try {
        Object.defineProperties(result, {
          ...(usageRecord.usage && (replaceUsage || !("usage" in result))
            ? {
                usage: {
                  configurable: true,
                  enumerable: true,
                  value: usageRecord.usage,
                  writable: true,
                },
              }
            : {}),
          usageRecord: {
            configurable: true,
            enumerable: true,
            value: usageRecord,
            writable: true,
          },
        })
        return result
      }
      catch {
        // Fall through to a wrapper when an existing property cannot be replaced.
      }
    }
    return {
      ...toAgentRunResult(result),
      raw: result,
      usage: usageRecord.usage,
      usageRecord,
    }
  }
  return cloneWithPropertyDescriptors(result, {
    ...(usageRecord.usage && (replaceUsage || !("usage" in result))
      ? {
          usage: {
            configurable: true,
            enumerable: true,
            value: usageRecord.usage,
            writable: true,
          },
        }
      : {}),
    usageRecord: {
      configurable: true,
      enumerable: true,
      value: usageRecord,
      writable: true,
    },
  })
}

export function resultWithPreservedProperties(result: unknown, descriptors: PropertyDescriptorMap): object {
  invariant(isRuntimeObject(result), "every caller passes an object result that has stream properties")
  const prototype = Object.getPrototypeOf(result)
  if (prototype !== Object.prototype && prototype !== null && Object.isExtensible(result)) {
    try {
      Object.defineProperties(result, descriptors)
      return result
    }
    catch {
      // Fall through to descriptor cloning for plain result objects and immutable properties.
    }
  }
  return cloneWithPropertyDescriptors(result, descriptors)
}

export async function resultWithStreamedTextAndUsage(
  result: unknown,
  text: string,
  usageRecord?: Extract<StreamEvent, { type: "usage" }>["usageRecord"],
  fallbackUsageRecord?: Extract<StreamEvent, { type: "usage" }>["usageRecord"],
  resolveUsage = true,
  filtered = false,
): Promise<unknown> {
  if (result instanceof Response) return result
  const streamedUsageRecord = usageRecord ?? fallbackUsageRecord
  const hasDeferredUsage = typeof result === "object" && result !== null && ["usage", "totalUsage"].some((property) => {
    try {
      const value = Reflect.get(result, property)
      if (!isRuntimeObject(value) || typeof Reflect.get(value, "then") !== "function") return false
      void Promise.resolve(value).catch(() => {})
      return true
    }
    catch {
      return false
    }
  })
  if (typeof result === "object" && result !== null && (filtered || isAsyncIterable(result)
    || hasTraceableStreamResult(result)
    || ((streamedUsageRecord !== undefined || hasDeferredUsage) && isUIMessageStreamResult(result)))) {
    const normalized = toAgentRunResultWithInheritedProperties(result, resolveUsage)
    const sourceUsageRecord = definedObjectPropertiesWithInherited(result, ["usageRecord"]).usageRecord
    const sourceUsageRecordProperties = mergedUsageRecords(sourceUsageRecord)
    const fallbackUsageRecordProperties = mergedUsageRecords(fallbackUsageRecord)
    const streamedUsageRecordProperties = mergedUsageRecords(usageRecord)
    const normalizedUsageRecordProperties = mergedUsageRecords(normalized.usageRecord)
    const hasSourceUsageRecord = Object.keys(sourceUsageRecordProperties).length > 0
    const sourceUsage = normalizedAgentUsage(sourceUsageRecordProperties.usage)
    let resolvedUsage = normalized.usage
    try {
      resolvedUsage = Reflect.get(result, "totalUsage") ?? resolvedUsage
    }
    catch {
      // Ignore provider totalUsage getters that cannot be read during finalization.
    }
    if (resolvedUsage && typeof resolvedUsage === "object") {
      let then: unknown
      try {
        then = Reflect.get(resolvedUsage, "then")
      }
      catch {
        // Keep normalizing readable usage fields when a provider exposes an unreadable then getter.
      }
      if (typeof then === "function") {
        const pendingUsage = Symbol("pending usage")
        try {
          resolvedUsage = await Promise.race([
            Promise.resolve(resolvedUsage),
            resolveUsage
              ? new Promise(resolve => setTimeout(resolve, 0, pendingUsage))
              : Promise.resolve(pendingUsage),
          ])
          if (resolvedUsage === pendingUsage) resolvedUsage = undefined
        }
        catch {
          resolvedUsage = undefined
        }
      }
    }
    const normalizedUsage = normalizedAgentUsage(resolvedUsage)
    let canonicalUsageRecord: AgentUsageRecord | undefined
    if (normalizedUsage) {
      try {
        const metadataSource = Object.create(result)
        Object.defineProperty(metadataSource, "totalUsage", {
          configurable: true,
          enumerable: true,
          value: normalizedUsage,
        })
        canonicalUsageRecord = await resolveAgentUsageRecord(metadataSource)
      }
      catch {
        canonicalUsageRecord = await resolveAgentUsageRecord({ usage: normalizedUsage })
      }
    }
    const canonicalUsage = canonicalUsageRecord?.usage
    let canonicalResolvedUsage: AgentUsage | undefined
    if (canonicalUsage) {
      canonicalResolvedUsage = { ...canonicalUsage }
      if (normalizedUsage?.details) canonicalResolvedUsage.details = normalizedUsage.details
      if (normalizedUsage?.inputTokenDetails) canonicalResolvedUsage.inputTokenDetails = normalizedUsage.inputTokenDetails
      if (normalizedUsage?.outputTokenDetails) canonicalResolvedUsage.outputTokenDetails = normalizedUsage.outputTokenDetails
      if (normalizedUsage?.raw !== undefined) canonicalResolvedUsage.raw = normalizedUsage.raw
    }
    const fallbackUsage = normalizedAgentUsage(fallbackUsageRecordProperties.usage)
    const streamedUsage = normalizedAgentUsage(streamedUsageRecordProperties.usage)
    const normalizedRecordUsage = normalizedAgentUsage(normalizedUsageRecordProperties.usage)
    const usageValues = [fallbackUsage, sourceUsage, normalizedRecordUsage, canonicalResolvedUsage, streamedUsage]
    const inputTokenDetails = mergedFiniteNumberObjects(...usageValues.map(value => value?.inputTokenDetails))
    const outputTokenDetails = mergedFiniteNumberObjects(...usageValues.map(value => value?.outputTokenDetails))
    let mergedUsage: AgentUsage | undefined
    if (usageValues.some(Boolean)) {
      mergedUsage = mergedAgentUsageScalars(...usageValues)
      if (usageValues.some(value => value?.details)) {
        mergedUsage.details = mergedReadableObjects(...usageValues.map(value => value?.details))
      }
      if (Object.keys(inputTokenDetails).length) mergedUsage.inputTokenDetails = inputTokenDetails
      if (Object.keys(outputTokenDetails).length) mergedUsage.outputTokenDetails = outputTokenDetails
    }
    const canonicalUsageRecordProperties = mergedUsageRecords(canonicalUsageRecord)
    const usageRecordValues = [fallbackUsageRecordProperties, sourceUsageRecordProperties, normalizedUsageRecordProperties, canonicalUsageRecordProperties, streamedUsageRecordProperties]
    let mergedUsageRecord: AgentUsageRecord | undefined
    if (mergedUsage || usageRecordValues.some(value => Object.keys(value).length > 0) || hasSourceUsageRecord) {
      mergedUsageRecord = {
        ...mergedUsageRecords(...usageRecordValues),
        ...(["credentialSource", "latency", "response", "run"] as const).reduce<Record<string, unknown>>((properties, key) => {
          const values = usageRecordValues.map(value => value[key])
          if (values.some(Boolean)) {
            properties[key] = mergedUsageRecordMetadata(key, ...values)
          }
          return properties
        }, {}),
      }
      if (mergedUsage) mergedUsageRecord.usage = mergedUsage
    }
    const normalizedWithoutUsage = { ...normalized }
    delete normalizedWithoutUsage.usage
    const finishResult = {
      ...normalizedWithoutUsage,
      raw: result,
      ...(filtered ? { [filteredStreamText]: true, text: text || undefined } : text ? { text: normalized.text || text } : {}),
      ...(mergedUsage ? { usage: mergedUsage } : {}),
      ...(mergedUsageRecord ? { usageRecord: mergedUsageRecord } : {}),
    }
    if (isAsyncIterable(result)) {
      Object.defineProperty(finishResult, Symbol.asyncIterator, {
        configurable: true,
        value: () => result[Symbol.asyncIterator](),
      })
    }
    return finishResult
  }
  return resultWithUsageRecord(resultWithStreamedText(result, text), streamedUsageRecord)
}

export function withStreamedResult(
  stream: AsyncIterable<unknown>,
  result: unknown,
  fallbackUsageRecord?: Extract<StreamEvent, { type: "usage" }>["usageRecord"]
    | ((resolveUsage: boolean) => MaybePromise<Extract<StreamEvent, { type: "usage" }>["usageRecord"] | undefined>),
  toolResults?: AgentToolResults,
  tools?: AgentToolSet,
  onUsage?: (record: AgentUsageRecord) => void,
) {
  const toolNames = new Map<string, string>()
  const toolTitles = new Map<string, string>()
  const toolDefaults = agentToolStreamDefaults(tools)
  const textPhases = new Map<string, AgentMessagePhase | "hidden">()
  const messageState: { messageId?: string } = {}
  let filtered = false
  let explicitTextPhaseSeen = false
  let finalText = ""
  let finalTextId: string | undefined
  let unphasedText = ""
  let usageRecord: Extract<StreamEvent, { type: "usage" }>["usageRecord"] | undefined
  let finalizedUsageRecord: AgentUsageRecord | undefined
  return {
    async finishResult(resultOverride: unknown = result, resolveUsage = true, bufferedUsage?: AgentUsageRecord) {
      const resolvedFallbackUsageRecord = typeof fallbackUsageRecord === "function"
        ? await fallbackUsageRecord(resolveUsage)
        : fallbackUsageRecord
      const finishResult = await resultWithStreamedTextAndUsage(resultOverride, explicitTextPhaseSeen ? finalText : unphasedText, usageRecord ?? bufferedUsage, resolvedFallbackUsageRecord, resolveUsage, filtered)
      finalizedUsageRecord = finishResult && typeof finishResult === "object"
        ? toAgentRunResult(finishResult).usageRecord
        : undefined
      return finishResult
    },
    finishUsage() {
      return finalizedUsageRecord
    },
    stream: (async function* () {
      for await (const chunk of stream) {
        const event = toAgentStreamEvent(chunk, toolNames, textPhases, toolDefaults, messageState, toolTitles)
        if (event?.type === "tool-result") toolResults?.collect(event)
        const explicitlyPhasedTextChunk = chunk && typeof chunk === "object"
          && "phase" in chunk && chunk.phase !== undefined
          && "type" in chunk && ["text", "text-delta", "text-end", "text-start"].includes(String(chunk.type))
        const assistant = !isNonAssistantText(chunk)
        if (!assistant) filtered = true
        if (assistant && (explicitlyPhasedTextChunk || (event?.type === "text-delta" && event.phase !== undefined))) {
          explicitTextPhaseSeen = true
          unphasedText = ""
        }
        if (assistant && event?.type === "text-delta" && event.text) {
          if (event.phase === "final") {
            const next = appendLatestFinalText(finalText, finalTextId, event)
            finalText = next.text
            finalTextId = next.identity
          }
          else if (!explicitTextPhaseSeen && event.phase === undefined) unphasedText += event.text
        }
        const attachedUsageRecord = chunk && typeof chunk === "object" && "usageRecord" in chunk
          // SAFETY: Stream chunks carrying usageRecord use the internal AgentUsageRecord shape.
          ? (chunk as { usageRecord?: AgentUsageRecord }).usageRecord
          : undefined
        const reported = event?.type === "usage"
          ? event.usageRecord
          : attachedUsageRecord ?? usageRecordFromStreamChunk(chunk, result)
        if (reported) usageRecord = streamUsageAfterChunk(chunk, usageRecord, reported)
        if (usageRecord) onUsage?.(usageRecord)
        yield chunk
        if (event?.type === "error" && !event.recoverable) {
          yield { type: "finish" }
          return
        }
      }
    })(),
  }
}

export async function includeReminderUsage(previous: AgentUsageRecord | undefined, current: unknown) {
  const latest = await resolveAgentUsageRecord(current)
  if (!previous && !latest) return current
  const runs: AgentUsageRecord[] = [previous ?? {}, latest ?? {}]
  const combined = combineCallRecords(runs, completeUsageTotals(runs))
  if (combined) combined.calls = runs.flatMap(record => record.calls?.length ? record.calls : [record])
  return resultWithResolvedUsageRecord(current, combined, true)
}
