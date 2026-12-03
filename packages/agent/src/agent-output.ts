import { hostReadableStream, isResponse } from "./internal/response.ts"

import { isRuntimeObject, isRuntimeRecord } from "./internal/runtime-type.ts"
import { getViteHubErrorShape } from "@vite-hub/runtime"
import { isExecutionBudgetExceededError } from "@vite-hub/runtime/internal/execution-budget"
import { publishedDeliveryArtifactsFromUnknown } from "./delivery-artifacts.ts"
import { isAsyncIterable } from "./internal/stream-result.ts"
import { finalChannelOutputSelectedSymbol } from "./internal/final-channel-output.ts"
import { gatewayAuthenticationRunError } from "./run-errors.ts"
import { synthesizedAgentOutputSymbol } from "./internal/synthesized-agent-output.ts"
import { decimalStringFromNumber, materializeAgentUsageCost } from "./internal/usage-pricing.ts"

import type { AgentActivity, AgentMessagePhase, StreamEvent } from "./messages.ts"
import type { AgentRunMetadata, AgentRunResult, AgentToolDefinition, AgentUsage, AgentUsageRecord } from "./types.ts"

export { isAsyncIterable } from "./internal/stream-result.ts"

const maxResponsePrototypeHops = 100

export function agentResultKind(result: unknown): string {
  if (result === null) return "null"
  if (isAsyncIterable(result)) return "stream"
  if (Array.isArray(result)) return "array"
  return typeof result
}

interface PrototypeWalk {
  chain: object[]
  complete: boolean
}

const maxPrototypeChainLength = 100
// Set while one usage record is built, so each object's prototype chain is read once.
let activePrototypeWalks: WeakMap<object, PrototypeWalk> | undefined

/**
 * Yields `value` and then its prototypes, at most 100 objects and without cycles.
 * While `usageRecordFromStreamChunk()` runs, every lookup on the same object shares one walk,
 * so a provider proxy that answers each prototype read with a fresh object stays bounded.
 */
function* boundedPrototypeChain(value: object): Generator<object, void, undefined> {
  let walk = activePrototypeWalks?.get(value)
  if (!walk) {
    walk = { chain: [value], complete: false }
    activePrototypeWalks?.set(value, walk)
  }
  for (let index = 0; ; index++) {
    if (index >= walk.chain.length) {
      if (walk.complete || walk.chain.length >= maxPrototypeChainLength) return
      let next: object | null
      try {
        next = Object.getPrototypeOf(walk.chain[index - 1]!)
      }
      catch {
        // Provider result proxies may reject prototype inspection.
        walk.complete = true
        return
      }
      if (!next || walk.chain.includes(next)) {
        walk.complete = true
        return
      }
      walk.chain.push(next)
    }
    yield walk.chain[index]!
  }
}

function resultPropertyDescriptor(value: unknown, key: PropertyKey): PropertyDescriptor | undefined {
  if (!isRuntimeObject(value)) return
  try {
    for (const owner of boundedPrototypeChain(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(owner, key)
      if (descriptor) return descriptor
    }
  }
  catch {
    // Provider result proxies may reject descriptor or prototype inspection.
  }
}

export function hasTraceableStreamResult(value: unknown): boolean {
  if (!isRuntimeRecord(value)) return false
  return ["fullStream", "stream", "textStream"].some((property) => {
    const descriptor = resultPropertyDescriptor(value, property)
    return descriptor !== undefined
      && ("get" in descriptor || isAsyncIterable(descriptor.value))
  })
}

function textFromContent(content: unknown): string | undefined {
  if (!Array.isArray(content)) return

  const text = content.flatMap((part) => {
    if (typeof part === "string") return [part]
    if (!part || typeof part !== "object") return []

    // SAFETY: Agent output normalization establishes the asserted stream result contract.
    const record = part as Record<string, unknown>
    const type = ownValue(record, "type")
    if (type !== "text" && type !== "text-delta") return []

    const value = ownValue(record, "text") ?? ownValue(record, "textDelta") ?? ownValue(record, "delta")
    return typeof value === "string" ? [value] : []
  }).join("")

  return text ? text : undefined
}

function ownValue(record: Record<string, unknown>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key)
  return descriptor && "value" in descriptor ? descriptor.value : undefined
}

function textFromResult(result: Record<string, unknown>): string | undefined {
  const text = ownValue(result, "text")
  if (typeof text === "string" && text) return text
  const output = ownValue(result, "output")
  if (typeof output === "string" && output) return output
  const rawOutput = ownValue(result, "_output")
  if (typeof rawOutput === "string" && rawOutput) return rawOutput
  const contentText = textFromContent(ownValue(result, "content"))
  if (contentText) return contentText

  const steps = ownValue(result, "steps")
  if (Array.isArray(steps)) {
    for (const step of steps.slice().reverse()) {
      if (step && typeof step === "object") {
        // SAFETY: Agent output normalization establishes the asserted stream result contract.
        const record = step as Record<string, unknown>
        const stepText = ownValue(record, "text")
        if (typeof stepText === "string" && stepText) return stepText
        const stepContentText = textFromContent(ownValue(record, "content"))
        if (stepContentText) return stepContentText
      }
    }
  }
}

function finalTextFromContent(content: unknown): string | undefined {
  if (!Array.isArray(content)) return

  const boundary = content.findLastIndex((part) => {
    if (!part || typeof part !== "object") return false
    // SAFETY: Agent output normalization establishes the asserted stream result contract.
    const type = ownValue(part as Record<string, unknown>, "type")
    return typeof type === "string" && type.startsWith("tool-")
  })
  return boundary >= 0 ? textFromContent(content.slice(boundary + 1)) ?? "" : undefined
}

function contentFromSteps(steps: unknown[]): unknown[] {
  return steps.flatMap((step) => {
    if (!isRuntimeRecord(step)) return []
    const content = ownValue(step, "content")
    const text = ownValue(step, "text")
    if (!Array.isArray(content)) return typeof text === "string" && text ? [{ text, type: "text" }] : []
    return typeof text === "string" && text && textFromContent(content) === undefined
      ? [...content, { text, type: "text" }]
      : content
  })
}

function structuredTextFromResult(result: Record<string, unknown>): string | undefined {
  const content = textFromContent(ownValue(result, "content"))
  if (content !== undefined) return content

  const steps = ownValue(result, "steps")
  if (!Array.isArray(steps)) return
  return textFromContent(contentFromSteps(steps))
}

function finalTextFromStructuredResult(result: Record<string, unknown>): string | undefined {
  const content = finalTextFromContent(ownValue(result, "content"))
  if (content !== undefined) return content

  const steps = ownValue(result, "steps")
  if (!Array.isArray(steps)) return
  return finalTextFromContent(contentFromSteps(steps))
}

export function finalTextFromAgentOutput(value: unknown): string | undefined {
  if (typeof value === "string") return value
  if (!isRuntimeRecord(value)) return

  const raw = ownValue(value, "raw")
  if (isRuntimeRecord(raw)) {
    const final = finalTextFromStructuredResult(raw)
    if (final === "" && Object.getOwnPropertyDescriptor(value, synthesizedAgentOutputSymbol)?.value === true) {
      return textFromResult(value) ?? final
    }
    return final ?? textFromResult(value)
  }

  const final = finalTextFromStructuredResult(value)
  if (final !== "") return final ?? textFromResult(value)

  const text = textFromResult(value)
  const structuredText = structuredTextFromResult(value)
  return text && structuredText !== text ? text : final
}

export function toAgentRunResult(value: unknown): AgentRunResult {
  if (typeof value !== "object" || value === null) {
    return { raw: value, text: typeof value === "string" ? value : undefined }
  }

  // SAFETY: Agent output normalization establishes the asserted stream result contract.
  const result = value as Record<string, unknown>
  const explicitText = ownValue(result, "text")
  const selectedChannelOutput = Object.getOwnPropertyDescriptor(result, finalChannelOutputSelectedSymbol)?.value === true
  const raw = selectedChannelOutput ? ownValue(result, "raw") : value
  const normalized = selectedChannelOutput && isRuntimeRecord(raw) ? raw : result
  const selectedValue = (key: string) => ownValue(result, key) ?? ownValue(normalized, key)
  const usageRecord = isUsageRecord(selectedValue("usageRecord"))
    // SAFETY: Agent output normalization establishes the asserted stream result contract.
    ? withFallbackUsageMetadata(withFallbackUsageMetadata(selectedValue("usageRecord") as AgentUsageRecord, result), normalized)
    : usageRecordFromUsage(selectedValue("usage") ?? selectedValue("totalUsage"), result, normalized)
  const artifacts = publishedDeliveryArtifactsFromUnknown(selectedValue("artifacts"))
  const sessionLog = selectedValue("sessionLog")
  return {
    ...(artifacts.length ? { artifacts } : {}),
    finishReason: selectedValue("finishReason"),
    raw,
    ...(typeof sessionLog === "string" ? { sessionLog } : {}),
    text: selectedChannelOutput && typeof explicitText === "string" ? explicitText : textFromResult(result),
    usage: selectedValue("usage") ?? usageRecord?.usage,
    usageRecord,
    warnings: selectedValue("warnings"),
  }
}

function isUsageRecord(value: unknown): value is AgentUsageRecord {
  if (!isRuntimeRecord(value)) return false
  const maxPrototypeHops = 100
  for (const key of ["calls", "cost", "credentialSource", "latency", "model", "provider", "raw", "response", "run", "transport", "usage"]) {
    const visited = new WeakSet<object>()
    let source: object | null = value
    let own = true
    for (let hops = 0; source && source !== Object.prototype && hops < maxPrototypeHops; hops++) {
      if (visited.has(source)) return false
      visited.add(source)
      let descriptor: PropertyDescriptor | undefined
      try {
        descriptor = Object.getOwnPropertyDescriptor(source, key)
      }
      catch {
        return false
      }
      if (descriptor) {
        // Plain prototype data can be ambient or polluted. Preserve class-backed
        // provider records, whose metadata is commonly exposed through getters.
        if (own || "get" in descriptor) return true
        break
      }
      try {
        source = Object.getPrototypeOf(source)
      }
      catch {
        return false
      }
      own = false
    }
  }
  return false
}

function readNumber(record: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = readableRecordValue(record, key)
    if (typeof value === "number" && Number.isFinite(value)) return value
  }
}

function firstStringField(record: Record<string, unknown> | undefined, ...keys: string[]): string | undefined {
  if (!record) return
  for (const key of keys) {
    const value = readableRecordValue(record, key)
    if (typeof value === "string" && value) return value
  }
}

/** Read own data and accessor properties while ignoring ambient prototype data. */
function readableRecordValue<T extends object, K extends keyof T>(record: T, key: K): T[K] | undefined
function readableRecordValue(record: unknown, key: string): unknown
function readableRecordValue(record: unknown, key: string): unknown {
  if (!isRuntimeRecord(record)) return
  for (const source of boundedPrototypeChain(record)) {
    if (source === Object.prototype) return
    let descriptor: PropertyDescriptor | undefined
    try {
      descriptor = Object.getOwnPropertyDescriptor(source, key)
    }
    catch {
      return
    }
    if (descriptor) {
      if (source !== record && !("get" in descriptor)) return
      try {
        return Reflect.get(record, key)
      }
      catch {
        return
      }
    }
  }
}

function readDetails(value: unknown): Record<string, number> | undefined {
  if (!isRuntimeRecord(value)) return
  const details: Record<string, number> = {}
  let descriptors: PropertyDescriptorMap
  try {
    descriptors = Object.getOwnPropertyDescriptors(value)
  }
  catch {
    return
  }
  for (const [key, descriptor] of Object.entries(descriptors)) {
    if (!descriptor.enumerable) continue
    try {
      const item = Reflect.get(value, key)
      if (typeof item === "number" && Number.isFinite(item)) details[key] = item
    }
    catch {
      // Ignore individual provider detail getters that cannot be read.
    }
  }
  return Object.keys(details).length ? details : undefined
}

function readableProperty(value: unknown, key: string): unknown {
  if (!isRuntimeRecord(value)) return
  try {
    return Reflect.get(value, key)
  }
  catch {
    return
  }
}

function readableRunMetadata(value: unknown): Record<string, unknown> {
  if (!isRuntimeRecord(value)) return {}
  const metadata: Record<string, unknown> = {}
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
      if (metadata[key] !== undefined || (!descriptor.enumerable && !("get" in descriptor))) continue
      try {
        const property = Reflect.get(value, key)
        if (property !== undefined) metadata[key] = property
      }
      catch {
        // Ignore individual run metadata getters that cannot be read.
      }
    }
    try {
      source = Object.getPrototypeOf(source)
    }
    catch {
      source = null
    }
  }
  for (const key of ["annotations", "channelId", "messageId", "origin", "runId", "threadId"] as const) {
    if (metadata[key] !== undefined) continue
    const property = readableProperty(value, key)
    if (property !== undefined) metadata[key] = property
  }
  return metadata
}

function mergedRunMetadata(...values: unknown[]): Partial<AgentRunMetadata> | undefined {
  const metadata = Object.assign({}, ...values.map(readableRunMetadata))
  const annotations = Object.assign({}, ...values.map(value =>
    readableRunMetadata(readableProperty(value, "annotations")),
  ))
  if (Object.keys(annotations).length) metadata.annotations = annotations
  return Object.keys(metadata).length ? metadata : undefined
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return isRuntimeRecord(value) && typeof value.then === "function"
}

async function resolveUsageValue(value: unknown): Promise<unknown> {
  return isPromiseLike(value) ? await value : value
}

function usageMetadataValue(result: unknown, key: string): unknown {
  if (!isRuntimeRecord(result)) return
  if (!hasTraceableStreamResult(result)) return readableRecordValue(result, key)
  // Stream result getters can create rejecting promise projections while the provider is still running.
  const descriptor = resultPropertyDescriptor(result, key)
  // Inherited data properties are ambient prototype metadata, not provider output.
  // Keep own data properties eligible while retaining the deferred-getter guard.
  if (descriptor && !(Object.prototype.hasOwnProperty.call(result, key) || "get" in descriptor)) return
  return descriptor && "value" in descriptor ? descriptor.value : undefined
}

function modelMetadataFromResult(result: unknown): Pick<AgentUsageRecord, "model" | "provider" | "transport"> | undefined {
  if (!isRuntimeRecord(result)) return
  const responseValue = usageMetadataValue(result, "response")
  const response = isRuntimeRecord(responseValue) ? responseValue : undefined
  const rawModel = firstStringField(response, "modelId", "model") ?? firstStringField(result, "modelId", "model")
  const provider = firstStringField(result, "provider")
  if (rawModel === undefined && provider !== "gateway") return
  const scope = rawModel && provider && provider !== "gateway" ? modelVendorScope(provider) : undefined
  const model = scope && rawModel && !rawModel.includes("/")
    ? `${scope}/${rawModel}`
    : rawModel
  return {
    ...(model !== undefined ? { model } : {}),
    ...(provider && provider !== "gateway" ? { provider: executionProviderScope(provider) } : {}),
    // SAFETY: Agent output normalization establishes the asserted stream result contract.
    ...(provider === "gateway" ? { transport: "gateway" as const } : {}),
  }
}

function executionProviderScope(provider: string): string {
  return provider
    .split(".", 1)[0]!
    .replace(/([a-z\d])([A-Z])/g, "$1-$2")
    .toLowerCase()
}

function modelVendorScope(provider: string): string {
  const normalized = provider.toLowerCase()
  if (normalized.split(".").includes("anthropic")) return "anthropic"
  return provider.includes(".") ? provider.split(".", 1)[0]! : provider
}

function isDateValue(value: unknown): value is Date {
  if (!isRuntimeRecord(value)) return false
  try {
    Date.prototype.getTime.call(value)
    return true
  }
  catch {
    return false
  }
}

function responseFromResult(result: unknown): AgentUsageRecord["response"] | undefined {
  if (!isRuntimeRecord(result)) return
  const responseValue = usageMetadataValue(result, "response")
  const response = isRuntimeRecord(responseValue) ? responseValue : undefined
  const id = firstStringField(response, "id")
  const timestamp = response ? readableRecordValue(response, "timestamp") : undefined
  const finishReason = usageMetadataValue(result, "finishReason")
  if (id === undefined && timestamp === undefined) return
  const output: NonNullable<AgentUsageRecord["response"]> = {}
  if (finishReason !== undefined) output.finishReason = finishReason
  if (id !== undefined) output.id = id
  if (isDateValue(timestamp) || typeof timestamp === "string") output.timestamp = timestamp
  return output
}

function latencyFromResult(result: unknown): AgentUsageRecord["latency"] | undefined {
  if (!isRuntimeRecord(result)) return
  const latencyValue = usageMetadataValue(result, "latency")
  const source = isRuntimeRecord(latencyValue) ? latencyValue : result
  const durationMs = readNumber(source, "durationMs", "duration_ms")
  const timeToFirstTokenMs = readNumber(source, "timeToFirstTokenMs", "ttftMs", "time_to_first_token_ms")
  const tokensPerSecond = readNumber(source, "tokensPerSecond", "tokens_per_second")
  if (durationMs === undefined && timeToFirstTokenMs === undefined && tokensPerSecond === undefined) return
  return {
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(timeToFirstTokenMs !== undefined ? { timeToFirstTokenMs } : {}),
    ...(tokensPerSecond !== undefined ? { tokensPerSecond } : {}),
  }
}

function providerCostFromResult(result: unknown): AgentUsageRecord["cost"] | undefined {
  if (!isRuntimeRecord(result)) return
  const providerMetadata = usageMetadataValue(result, "providerMetadata")
  if (!isRuntimeRecord(providerMetadata)) return
  for (const metadata of Object.values(providerMetadata)) {
    const usage = isRuntimeRecord(metadata) ? readableRecordValue(metadata, "usage") : undefined
    const cost = isRuntimeRecord(usage) ? readableRecordValue(usage, "cost") : undefined
    if (typeof cost === "number" && Number.isFinite(cost) && cost >= 0) {
      return materializeAgentUsageCost({
        estimated: false,
        source: "provider",
        usd: decimalStringFromNumber(Object.is(cost, -0) ? 0 : cost),
      })
    }
  }
}

function usageRecordFromUsage(
  rawUsage: unknown,
  metadataSource?: unknown,
  fallbackMetadataSource?: unknown,
  run?: Partial<AgentRunMetadata>,
): AgentUsageRecord | undefined {
  if (!isRuntimeRecord(rawUsage)) return
  const inputTokens = readNumber(rawUsage, "inputTokens", "promptTokens", "input_tokens", "prompt_tokens")
  const outputTokens = readNumber(rawUsage, "outputTokens", "completionTokens", "output_tokens", "completion_tokens")
  const totalTokens = readNumber(rawUsage, "totalTokens", "tokens", "total_tokens")
    ?? (inputTokens !== undefined && outputTokens !== undefined ? inputTokens + outputTokens : undefined)
  const inputTokenDetails = readDetails(readableRecordValue(rawUsage, "inputTokenDetails")
    ?? readableRecordValue(rawUsage, "input_token_details")
    ?? readableRecordValue(rawUsage, "promptTokenDetails")
    ?? readableRecordValue(rawUsage, "prompt_token_details"))
  const outputTokenDetails = readDetails(readableRecordValue(rawUsage, "outputTokenDetails")
    ?? readableRecordValue(rawUsage, "output_token_details")
    ?? readableRecordValue(rawUsage, "completionTokenDetails")
    ?? readableRecordValue(rawUsage, "completion_token_details"))
  const usage: AgentUsage = {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(inputTokenDetails ? { inputTokenDetails } : {}),
    ...(outputTokenDetails ? { outputTokenDetails } : {}),
  }
  if (!Object.keys(usage).length) {
    if (!Object.keys(rawUsage).length) return
    usage.details = rawUsage
  }
  const modelMetadata = modelMetadataFromResult(metadataSource) ?? modelMetadataFromResult(fallbackMetadataSource)
  const response = responseFromResult(metadataSource) ?? responseFromResult(fallbackMetadataSource)
  const latency = latencyFromResult(metadataSource) ?? latencyFromResult(fallbackMetadataSource)
  const cost = providerCostFromResult(metadataSource) ?? providerCostFromResult(fallbackMetadataSource)
  return {
    ...(cost ? { cost } : {}),
    ...(latency ? { latency } : {}),
    ...modelMetadata,
    ...(response ? { response } : {}),
    ...(run ? { run } : {}),
    usage,
  }
}

function withFallbackUsageMetadata(
  record: AgentUsageRecord,
  fallbackMetadataSource: unknown,
  run?: Partial<AgentRunMetadata>,
): AgentUsageRecord {
  const compound = Boolean(readableRecordValue(record, "calls")?.length)
  const modelMetadata = modelMetadataFromResult(fallbackMetadataSource)
  const model = readableRecordValue(record, "model") ?? (compound ? undefined : modelMetadata?.model)
  const transport = readableRecordValue(record, "transport") ?? (compound ? undefined : modelMetadata?.transport)
  let cost = compound ? undefined : providerCostFromResult(fallbackMetadataSource)
  try {
    const recordCost = readableRecordValue(record, "cost")
    if (recordCost) cost = materializeAgentUsageCost(recordCost)
  }
  catch {
    cost = compound ? undefined : providerCostFromResult(fallbackMetadataSource)
  }
  const response = readableRecordValue(record, "response") ?? (compound ? undefined : responseFromResult(fallbackMetadataSource))
  const latency = readableRecordValue(record, "latency") ?? (compound ? undefined : latencyFromResult(fallbackMetadataSource))
  const credentialSource = readableRecordValue(record, "credentialSource")
  const runMetadata = mergedRunMetadata(run, readableRecordValue(record, "run"))
  const provider = readableRecordValue(record, "provider") ?? (compound ? undefined : modelMetadata?.provider)
  const usage = readableRecordValue(record, "usage")
  const calls = readableRecordValue(record, "calls")
  const raw = readableRecordValue(record, "raw")
  if (!model && !provider && !transport && !cost && !response && !latency && !credentialSource && !runMetadata && !usage) return record
  const result = { ...record }
  if (cost) result.cost = cost
  if (credentialSource) result.credentialSource = credentialSource
  if (latency) result.latency = latency
  if (model) result.model = model
  if (provider) result.provider = provider
  if (response) result.response = response
  if (runMetadata) result.run = runMetadata
  if (transport) result.transport = transport
  if (usage) result.usage = usage
  if (calls !== undefined) result.calls = calls
  if (raw !== undefined) result.raw = raw
  return result
}

export function usageRecordFromStreamChunk(chunk: unknown, fallbackMetadataSource?: unknown, run?: Partial<AgentRunMetadata>): AgentUsageRecord | undefined {
  if (activePrototypeWalks) return usageRecordFromStreamChunkOnce(chunk, fallbackMetadataSource, run)
  activePrototypeWalks = new WeakMap()
  try {
    return usageRecordFromStreamChunkOnce(chunk, fallbackMetadataSource, run)
  }
  finally {
    activePrototypeWalks = undefined
  }
}

function usageRecordFromStreamChunkOnce(chunk: unknown, fallbackMetadataSource?: unknown, run?: Partial<AgentRunMetadata>): AgentUsageRecord | undefined {
  if (!isRuntimeRecord(chunk)) return
  const type = String(readableRecordValue(chunk, "type") || "")
  const usageRecord = readableRecordValue(chunk, "usageRecord")
  if (type === "usage" && isUsageRecord(usageRecord)) {
    return withFallbackUsageMetadata(
      withFallbackUsageMetadata(usageRecord, chunk, run),
      fallbackMetadataSource,
      run,
    )
  }
  return usageRecordFromUsage(type === "finish-step"
    ? readableRecordValue(chunk, "usage")
    : type === "finish"
      ? readableRecordValue(chunk, "usage") ?? readableRecordValue(chunk, "totalUsage")
      : undefined, chunk, fallbackMetadataSource, run)
}

async function usageFromResult(result: unknown, run?: Partial<AgentRunMetadata>): Promise<AgentUsageRecord | undefined> {
  if (!isRuntimeRecord(result)) return
  return usageRecordFromUsage(await resolveUsageValue(readableRecordValue(result, "usage") ?? readableRecordValue(result, "totalUsage")), result, undefined, run)
}

export async function resolveAgentUsageRecord(value: unknown, run?: Partial<AgentRunMetadata>): Promise<AgentUsageRecord | undefined> {
  if (!isRuntimeRecord(value)) return
  const usageRecord = ownValue(value, "usageRecord")
  if (isUsageRecord(usageRecord)) return withFallbackUsageMetadata(usageRecord, value, run)
  return await usageFromResult(value, run) ?? await usageFromResult(readableRecordValue(value, "raw"), run)
}

/** Resolve usage while a provider stream is still active without evaluating deferred getters. */
export async function resolveAgentUsageRecordDuringStream(value: unknown, run?: Partial<AgentRunMetadata>): Promise<AgentUsageRecord | undefined> {
  if (!isRuntimeRecord(value)) return
  const usageRecord = ownValue(value, "usageRecord")
  if (isUsageRecord(usageRecord)) return withFallbackUsageMetadata(usageRecord, value, run)
  const usage = usageMetadataValue(value, "usage") ?? usageMetadataValue(value, "totalUsage")
  if (usage !== undefined) {
    return usageRecordFromUsage(await resolveUsageValue(usage), value, undefined, run)
  }
  const raw = usageMetadataValue(value, "raw")
  if (!isRuntimeRecord(raw)) return
  return usageRecordFromUsage(
    await resolveUsageValue(usageMetadataValue(raw, "usage") ?? usageMetadataValue(raw, "totalUsage")),
    raw,
    undefined,
    run,
  )
}

function optionalMessageId(messageId: string | undefined): { messageId?: string } {
  return messageId ? { messageId } : {}
}

export function appendLatestFinalText(
  text: string,
  identity: string | undefined,
  event: Extract<StreamEvent, { type: "text-delta" }>,
): { identity: string | undefined, text: string } {
  const nextIdentity = event.messageId ?? event.id
  return {
    identity: nextIdentity ?? identity,
    text: nextIdentity && identity && nextIdentity !== identity ? event.text : text + event.text,
  }
}

function optionalDurationMs(durationMs: number | undefined): { durationMs?: number } {
  return durationMs === undefined ? {} : { durationMs }
}

function optionalTitle(title: unknown): { title?: string } {
  return typeof title === "string" && title.trim() ? { title } : {}
}

type AgentToolStreamDefaults = ReadonlyMap<string, Pick<AgentToolDefinition, "activity" | "title">>

/** Collect the activity and title that tool events inherit when the driver does not provide them. */
export function agentToolStreamDefaults(tools: Readonly<Record<string, Pick<AgentToolDefinition, "activity" | "title">>> | undefined): AgentToolStreamDefaults {
  return new Map(Object.entries(tools || {}).flatMap(([name, tool]) => tool.activity || tool.title
    ? [[name, { ...(tool.activity ? { activity: tool.activity } : {}), ...(tool.title ? { title: tool.title } : {}) }]]
    : []))
}

function toolTitle(value: Record<string, unknown>, defaults: Pick<AgentToolDefinition, "title"> | undefined, id: string, toolTitles?: Map<string, string>, completed = false): { title?: string } {
  const title = optionalTitle(value.title)
  if (title.title) toolTitles?.set(id, title.title)
  const resolved = title.title ? title : optionalTitle(toolTitles?.get(id) ?? defaults?.title)
  if (completed) toolTitles?.delete(id)
  return resolved
}

function agentActivity(value: unknown): AgentActivity | undefined {
  if (!value || typeof value !== "object") return
  // SAFETY: Agent output normalization establishes the asserted stream result contract.
  const activity = value as { kind?: unknown, name?: unknown }
  if (activity.kind === "tool") return { kind: "tool" }
  if (activity.kind === "action" && typeof activity.name === "string" && activity.name) return { kind: "action", name: activity.name }
}

function optionalAgentActivity(value: unknown): { activity?: AgentActivity } {
  const activity = agentActivity(value)
  return activity ? { activity } : {}
}

export function toAgentStreamEvent(
  chunk: unknown,
  toolNames?: Map<string, string>,
  textPhases?: Map<string, AgentMessagePhase | "hidden">,
  toolDefaults?: AgentToolStreamDefaults,
  messageState?: { messageId?: string },
  toolTitles?: Map<string, string>,
): StreamEvent | undefined {
  if (typeof chunk === "string") {
    return { text: chunk, type: "text-delta" }
  }
  if (!chunk || typeof chunk !== "object") {
    return undefined
  }

  // SAFETY: Agent output normalization establishes the asserted stream result contract.
  const value = chunk as Record<string, unknown>
  const type = String(value.type || "")
  const explicitMessageId = typeof value.messageId === "string" ? value.messageId : undefined
  if (type === "start") {
    if (messageState) messageState.messageId = explicitMessageId
    return undefined
  }
  const messageId = explicitMessageId ?? messageState?.messageId
  const hasExplicitPhase = "phase" in value && value.phase !== undefined
  const phase = value.phase === "commentary"
    ? "commentary"
    : value.phase === "final" || value.phase === "final_answer"
      ? "final"
      : undefined
  const textId = typeof value.id === "string" ? value.id : undefined
  if (type === "text-start") {
    if (textId) {
      textPhases?.delete(textId)
      if (hasExplicitPhase) textPhases?.set(textId, phase ?? "hidden")
    }
    return undefined
  }
  if (type === "text-end") {
    if (textId) textPhases?.delete(textId)
    return undefined
  }
  if (type === "text-delta" || type === "text") {
    if (textId && hasExplicitPhase) {
      textPhases?.delete(textId)
      textPhases?.set(textId, phase ?? "hidden")
    }
    if (hasExplicitPhase && !phase) return undefined
    const inheritedPhase = !hasExplicitPhase && textId ? textPhases?.get(textId) : undefined
    if (inheritedPhase === "hidden") return undefined
    const textPhase = phase ?? inheritedPhase
    // SAFETY: Agent output normalization establishes the asserted stream result contract.
    return { id: textId, ...optionalMessageId(messageId), ...(textPhase ? { phase: textPhase } : {}), ...(typeof value.role === "string" ? { role: value.role as never } : {}), text: String(value.text || value.textDelta || value.delta || ""), type: "text-delta" }
  }
  if (type === "reasoning-delta" && typeof value.text === "string" && typeof value.id === "string" && /^reasoning(?:_summary)?_text:/.test(value.id)) {
    // Only the provider Driver's reasoning event, by its `providerTextDeltaId` prefix. AI SDK reasoning chunks stay hidden.
    return { ...(typeof value.id === "string" ? { id: value.id } : {}), text: value.text, type: "reasoning-delta" }
  }
  if (type === "data" || type.startsWith("data-")) {
    // SAFETY: Agent output normalization establishes the asserted stream result contract.
    return { data: value.data, id: value.id as string | undefined, ...optionalMessageId(messageId), ...(typeof value.transient === "boolean" ? { transient: value.transient } : {}), type: type as "data" | `data-${string}` }
  }
  if (type === "tool-input-start") {
    const id = String(value.id || value.toolCallId)
    const name = String(value.toolName || value.name || toolNames?.get(id) || "tool")
    toolNames?.set(id, name)
    return { ...optionalAgentActivity(value.activity ?? toolDefaults?.get(name)?.activity), id, input: value.input, ...optionalMessageId(messageId), name, ...toolTitle(value, toolDefaults?.get(name), id, toolTitles), type: "tool-input-start" }
  }
  if (type === "tool-call" || type === "tool-input-available") {
    const id = String(value.toolCallId ?? value.id)
    const name = String(value.toolName ?? value.name ?? toolNames?.get(id) ?? "tool")
    toolNames?.set(id, name)
    return { ...optionalAgentActivity(value.activity ?? toolDefaults?.get(name)?.activity), id, input: value.input ?? value.args, ...optionalMessageId(messageId), name, ...toolTitle(value, toolDefaults?.get(name), id, toolTitles), type: "tool-call" }
  }
  if (type === "tool-result" || type === "tool-output-available") {
    const id = String(value.toolCallId ?? value.id)
    const name = String(value.toolName ?? value.name ?? toolNames?.get(id) ?? "tool")
    const result = { ...optionalAgentActivity(value.activity ?? toolDefaults?.get(name)?.activity), ...optionalDurationMs(readNumber(value, "durationMs", "duration")), error: typeof value.error === "string" ? value.error : undefined, id, ...optionalMessageId(messageId), name, output: value.output ?? value.result, ...toolTitle(value, toolDefaults?.get(name), id, toolTitles, true), type: "tool-result" } as const
    toolNames?.delete(id)
    return result
  }
  if (type === "tool-error" || type === "tool-output-error") {
    const id = String(value.toolCallId ?? value.id)
    const error = value.error instanceof Error
      ? value.error.message
      : typeof value.errorText === "string"
        ? value.errorText
        : String(value.error || "Unknown tool error")
    const name = String(value.toolName ?? value.name ?? toolNames?.get(id) ?? "tool")
    const result = { ...optionalAgentActivity(value.activity ?? toolDefaults?.get(name)?.activity), ...optionalDurationMs(readNumber(value, "durationMs", "duration")), error, id, ...optionalMessageId(messageId), name, output: value.output ?? value.result, ...toolTitle(value, toolDefaults?.get(name), id, toolTitles, true), type: "tool-result" } as const
    toolNames?.delete(id)
    return result
  }
  if (type === "approval-request") {
    return { id: String(value.id), input: value.input, ...optionalMessageId(messageId), name: String(value.name || "approval"), reason: typeof value.reason === "string" ? value.reason : undefined, type: "approval-request" }
  }
  if (type === "tool-approval-request") {
    const id = String(value.approvalId ?? value.id)
    const toolCallId = String(value.toolCallId ?? id)
    return { id, ...optionalMessageId(messageId), name: String(value.toolName ?? toolNames?.get(toolCallId) ?? "tool"), toolCallId, type: "approval-request" }
  }
  if (type === "approval-decision") {
    // SAFETY: Agent output normalization establishes the asserted stream result contract.
    return { approved: value.approved === true, decidedAt: value.decidedAt as Date | string | undefined, id: String(value.id), ...optionalMessageId(messageId), reason: typeof value.reason === "string" ? value.reason : undefined, type: "approval-decision" }
  }
  if (type === "error") {
    const approvalRequest = getViteHubErrorShape(value.error)?.code === "APPROVAL_REQUIRED"
      && value.error instanceof Error
      && isRuntimeRecord(value.error.cause)
      ? value.error.cause
      : undefined
    const approvalId = approvalRequest?.id
    if (approvalRequest && typeof approvalId === "string") {
      const request = approvalRequest
      const capability = typeof request.capability === "string" ? request.capability : approvalId
      const reason = typeof request.reason === "string" ? request.reason : undefined
      return { id: approvalId, input: request.input, ...optionalMessageId(messageId), name: capability, reason, type: "approval-request" }
    }
    // SAFETY: Agent output normalization establishes the asserted stream result contract.
    const error = value.error
    const crossRealmError = crossRealmStreamError(error)
    const diagnostic = gatewayAuthenticationRunError(error)
    const event = {
      ...(diagnostic ? { code: diagnostic.code } : {}),
      error: diagnostic
        ? `${diagnostic.why} ${diagnostic.fix}`
        : crossRealmError?.message ?? unbrandedSameRealmErrorMessage(error) ?? safeStreamErrorString(error),
      ...(typeof value.id === "string" ? { id: value.id } : {}),
      ...optionalMessageId(messageId),
      ...(value.recoverable === true ? { recoverable: true } : {}),
      type: "error" as const,
    }
    if (crossRealmError) Object.defineProperty(event, agentStreamErrorSymbol, { value: crossRealmError.value })
    return event
  }
  if (type === "usage" && isUsageRecord(value.usageRecord)) {
    return { ...optionalMessageId(messageId), type: "usage", usageRecord: value.usageRecord }
  }
  if (type === "finish") {
    const reason = typeof value.finishReason === "string" ? value.finishReason : typeof value.reason === "string" ? value.reason : undefined
    return { ...optionalMessageId(messageId), ...(reason ? { reason } : {}), type: "finish" }
  }
  return undefined
}

function crossRealmStreamError(error: unknown): { message: string; value: object } | undefined {
  if (error === null || typeof error !== "object") return
  try {
    const currentIsError: unknown = Reflect.get(Error, "isError")
    // Node exposes the same intrinsic brand check through util.types. Use it
    // when Error.isError is unavailable so custom Symbol.toStringTag values
    // remain valid while prototype-only forgeries are rejected.
    const processValue: unknown = Reflect.get(globalThis, "process")
    const getBuiltinModule: unknown = processValue && typeof processValue === "object"
      ? Reflect.get(processValue, "getBuiltinModule")
      : undefined
    const nativeIsError = typeof getBuiltinModule === "function"
      ? Reflect.get(Reflect.apply(getBuiltinModule, processValue, ["util"]), "types")
      : undefined
    const intrinsicIsError = isRuntimeRecord(nativeIsError)
      ? Reflect.get(nativeIsError, "isNativeError")
      : undefined
    const hasToStringTag = Symbol.toStringTag in error
    // A proxy can hide the tag from the `in` check while returning a forged
    // value from property access. Reject that inconsistent shape before the
    // structural fallback can mistake it for an Error.
    if (!hasToStringTag && Reflect.get(error, Symbol.toStringTag) === "Error") return
    const nativeBranded = typeof currentIsError === "function"
      ? currentIsError(error) === true
      : typeof intrinsicIsError === "function"
        ? intrinsicIsError(error) === true
        : undefined
    if (nativeBranded === false) return
    // Avoid traversing arbitrary provider objects with structuredClone when
    // no native brand helper is available. Genuine Errors either expose the
    // intrinsic Error tag, inherit from Error in this realm, or carry a
    // custom toStringTag that still needs clone validation.
    if (nativeBranded === undefined && !hasToStringTag
      && Object.prototype.toString.call(error) !== "[object Error]"
      && !(error instanceof Error)) return
    // A custom tag alone is not evidence of an Error. Avoid cloning arbitrary
    // provider payloads unless they expose one of the standard Error fields;
    // genuine cross-realm Errors provide these even when their tag is custom.
    if (nativeBranded === undefined && hasToStringTag && !(error instanceof Error)
      && !Reflect.has(error, "message") && !Reflect.has(error, "stack") && !Reflect.has(error, "cause")) return
    // structuredClone preserves the intrinsic Error brand but does not copy
    // user-defined symbol tags or an Error prototype chain onto plain objects.
    // Prefer it when available so configurable stack descriptors cannot forge
    // the fallback brand.
    const structuredClone = Reflect.get(globalThis, "structuredClone")
    let cloneBranded = false
    if (typeof structuredClone === "function") {
      try {
        const clone = Reflect.apply(structuredClone, globalThis, [error])
        if (Object.prototype.toString.call(clone) !== "[object Error]" && nativeBranded !== true) return
        // A successful clone carries the engine's intrinsic Error brand. Keep
        // this result so Firefox-style configurable data `stack` properties
        // do not need to resemble V8's accessor descriptor.
        cloneBranded = true
      }
      catch {
        // No portable brand signal remains when cloning fails.
      }
    }
    // A failed clone provides no portable brand signal. Prototype chains and
    // stack descriptors are forgeable (including by copying native accessors),
    // so fail closed rather than preserving an attacker-controlled object.
    const branded = cloneBranded || nativeBranded === true
    if (!branded) return
    const message = Reflect.get(error, "message")
    return { message: message === undefined ? "" : String(message), value: error }
  }
  catch {
    return
  }
}

function hasNativeErrorBrandCheck(): boolean {
  try {
    if (typeof Reflect.get(Error, "isError") === "function") return true
    const processValue: unknown = Reflect.get(globalThis, "process")
    return Boolean(processValue && typeof processValue === "object"
      && typeof Reflect.get(processValue, "getBuiltinModule") === "function")
  }
  catch {
    return false
  }
}

/**
 * The message of an Error of this realm when no native brand check exists and cloning failed.
 * The event shows the message but does not carry the Error, because nothing proves its brand.
 */
function unbrandedSameRealmErrorMessage(error: unknown): string | undefined {
  if (!(error instanceof Error) || hasNativeErrorBrandCheck()) return
  try {
    const message = Reflect.get(error, "message")
    return message === undefined ? "" : String(message)
  }
  catch {
    return
  }
}

function safeStreamErrorString(error: unknown): string {
  try {
    const value = error || "Unknown error"
    const text = String(value)
    if (text === "Error" && typeof value === "object" && value !== null
      && Reflect.getPrototypeOf(value) === Error.prototype) {
      return "[object Object]"
    }
    return text
  }
  catch {
    return "Unknown error"
  }
}

export const agentStreamErrorSymbol: unique symbol = Symbol("vitehub.agent-stream-error")

function isBudgetExhaustionEvent(event: StreamEvent): boolean {
  // SAFETY: Stream events carry this private marker only when the runtime attached a RUNTIME_EXECUTION_BUDGET_EXCEEDED error.
  return event.type === "error"
    && isExecutionBudgetExceededError((event as StreamEvent & { [agentStreamErrorSymbol]?: unknown })[agentStreamErrorSymbol])
}

async function* streamChunksToEvents(
  chunks: AsyncIterable<unknown>,
  usageSource?: unknown,
  observation?: { explicitTextPhaseSeen: boolean },
): AsyncIterable<StreamEvent> {
  const toolNames = new Map<string, string>()
  const textPhases = new Map<string, AgentMessagePhase>()
  const messageState: { messageId?: string } = {}
  let usageRecord: AgentUsageRecord | undefined
  let explicitUsageEvent = false
  let finishEvent: StreamEvent | undefined
  try {
    for await (const chunk of chunks) {
      const explicitlyPhasedTextChunk = chunk && typeof chunk === "object"
        && "phase" in chunk && chunk.phase !== undefined
        && "type" in chunk && ["text", "text-delta", "text-end", "text-start"].includes(String(chunk.type))
      if (explicitlyPhasedTextChunk && observation) observation.explicitTextPhaseSeen = true
      if (!explicitUsageEvent) usageRecord = usageRecordFromStreamChunk(chunk, usageSource) ?? usageRecord
      const event = toAgentStreamEvent(chunk, toolNames, textPhases, undefined, messageState)
      if (!event) continue
      if (event.type === "text-delta" && event.phase !== undefined && observation) {
        observation.explicitTextPhaseSeen = true
      }
      if (event.type === "usage") {
        usageRecord = withFallbackUsageMetadata(event.usageRecord, usageSource)
        explicitUsageEvent = true
        continue
      }
      if (event.type === "finish") {
        finishEvent = event
        continue
      }
      if (event.type === "error" && !event.recoverable && usageRecord) {
        yield { type: "usage", usageRecord }
        usageRecord = undefined
      }
      yield event
      if (event.type === "error" && (!event.recoverable || isBudgetExhaustionEvent(event))) return
    }
  }
  catch (error) {
    if (usageRecord) yield { type: "usage", usageRecord }
    throw error
  }
  usageRecord ??= await usageFromResult(usageSource)
  if (usageRecord) yield { type: "usage", usageRecord }
  yield finishEvent ?? { type: "finish" }
}

async function* streamChunksToEventsWithTextFallback(
  chunks: AsyncIterable<unknown>,
  usageSource: unknown,
  getTextIterator: () => AsyncIterator<unknown> | undefined,
  initialTextIterator?: AsyncIterator<unknown>,
): AsyncIterable<StreamEvent> {
  let hasText = false
  const observation = { explicitTextPhaseSeen: false }
  const terminalEvents: StreamEvent[] = []
  let textIterator = initialTextIterator
  let textIteratorClosed = false
  try {
    for await (const event of streamChunksToEvents(chunks, usageSource, observation)) {
      if (event.type === "text-delta" && event.text) hasText = true
      if (event.type === "finish" || event.type === "usage") {
        terminalEvents.push(event)
        continue
      }
      if (event.type === "error" && !event.recoverable) {
        // Fatal consumers stop pulling here, so flush retained accounting first.
        for (const terminal of terminalEvents.splice(0)) {
          if (terminal.type === "usage") yield terminal
        }
      }
      yield event
      if (event.type === "error" && (!event.recoverable || isBudgetExhaustionEvent(event))) return
    }
    if (!hasText && !observation.explicitTextPhaseSeen) {
      textIterator ??= getTextIterator()
      if (!textIterator) {
        yield* terminalEvents
        return
      }
      for (;;) {
        const result = await textIterator.next()
        if (result.done) {
          textIteratorClosed = true
          break
        }
        const text = result.value
        if (typeof text === "string" && text) {
          yield { text, type: "text-delta" }
        }
      }
    }
  }
  catch (error) {
    // The source may fail after measuring usage or during fallback text.
    // Preserve its counters without reporting a successful finish.
    for (const event of terminalEvents) {
      if (event.type === "usage") yield event
    }
    throw error
  }
  finally {
    if (textIterator && !textIteratorClosed) {
      await textIterator.return?.()
    }
  }
  yield* terminalEvents
}

function hasPropertyGetter(value: unknown, key: PropertyKey): boolean {
  if (!isRuntimeObject(value)) return false
  let current: object | null = value
  const visited = new Set<object>()
  for (let hop = 0; current && hop < maxResponsePrototypeHops && !visited.has(current); hop++) {
    visited.add(current)
    const descriptor = Object.getOwnPropertyDescriptor(current, key)
    if (descriptor) return typeof descriptor.get === "function"
    // SAFETY: Agent output normalization establishes the asserted stream result contract.
    current = Object.getPrototypeOf(current) as object | null
  }
  return false
}

export async function* streamAgentOutputToEvents(value: unknown): AsyncIterable<StreamEvent> {
  if (typeof value === "string") {
    if (value) yield { text: value, type: "text-delta" }
    yield { type: "finish" }
    return
  }
  const result = value && typeof value === "object"
    // SAFETY: Agent output normalization establishes the asserted stream result contract.
    ? value as { fullStream?: unknown, stream?: unknown, textStream?: unknown }
    : undefined
  const textStreamIsLazy = !!result && hasPropertyGetter(result, "textStream")
  let textStreamRead = !textStreamIsLazy
  let textStreamCandidate = textStreamRead ? result?.textStream : undefined
  const getTextStream = () => {
    if (!textStreamRead) {
      textStreamCandidate = result?.textStream
      textStreamRead = true
    }
    return isAsyncIterable(textStreamCandidate) ? textStreamCandidate : undefined
  }
  let textIterator: AsyncIterator<unknown> | undefined
  const getTextIterator = () => (textIterator ??= getTextStream()?.[Symbol.asyncIterator]())
  // A Response takes precedence over incidental generic fields such as `textStream`.
  if (isResponse(value)) {
    if (value.body) {
      for await (const text of hostReadableStream(value.body).pipeThrough(new TextDecoderStream())) {
        if (text) yield { text, type: "text-delta" }
      }
    }
    yield { type: "finish" }
    return
  }
  if (isAsyncIterable(result?.stream)) {
    const initialTextIterator = textStreamIsLazy ? undefined : getTextIterator()
    yield* streamChunksToEventsWithTextFallback(result.stream, result, getTextIterator, initialTextIterator)
    return
  }
  const fullStream = result?.fullStream
  if (isAsyncIterable(fullStream)) {
    const initialTextIterator = textStreamIsLazy ? undefined : getTextIterator()
    yield* streamChunksToEventsWithTextFallback(fullStream, result, getTextIterator, initialTextIterator)
    return
  }
  const textStream = getTextStream()
  if (textStream) {
    for await (const text of textStream) {
      if (typeof text === "string" && text) {
        yield { text, type: "text-delta" }
      }
    }
    const usageRecord = await resolveAgentUsageRecord(value)
    if (usageRecord) yield { type: "usage", usageRecord }
    yield { type: "finish" }
    return
  }
  if (isAsyncIterable(value)) {
    // SAFETY: Agent output normalization establishes the asserted stream result contract.
    yield* streamChunksToEvents(value as AsyncIterable<unknown>)
    return
  }
  // Explicit Agent streams take precedence over response-shaped output fields.
  const text = typeof value === "object" && value !== null
    // SAFETY: Agent output normalization establishes the asserted stream result contract.
    ? textFromResult(value as Record<string, unknown>)
    : undefined
  if (typeof text === "string") {
    if (text) yield { text, type: "text-delta" }
    const usageRecord = await resolveAgentUsageRecord(value)
    if (usageRecord) {
      yield { type: "usage", usageRecord }
    }
    // SAFETY: Agent output normalization establishes the asserted stream result contract.
    const reason = typeof (value as { finishReason?: unknown }).finishReason === "string"
      // SAFETY: Agent output normalization establishes the asserted stream result contract.
      ? (value as { finishReason: string }).finishReason
      : undefined
    yield { ...(reason ? { reason } : {}), type: "finish" }
    return
  }
}
