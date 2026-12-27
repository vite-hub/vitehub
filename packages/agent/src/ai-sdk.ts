import { executionBudgetMiddleware } from "./internal/execution-budget-middleware.ts"
import { resolveAgentInstructions } from "./agent-instructions.ts"
import { formatRuntimeDiagnosticError, type ExecutionBudget, type ExecutionBudgetExceededError } from "@vite-hub/runtime"
import { isExecutionBudgetExceededError } from "@vite-hub/runtime/internal/execution-budget"
import { readAgentErrorProperty } from "./agent-error.ts"
import { getMessageText, isArrayBufferValue, isAttachmentBlob, isAttachmentData, isAttachmentPart, isUint8ArrayValue, resolveAttachmentData } from "./messages.ts"
import {
  cloneWithPropertyDescriptors,
  isAsyncIterable,
  teeingAsyncIterableStreamDescriptor,
} from "./internal/stream-result.ts"
import { loadAiSdk } from "./internal/ai-sdk-runtime.ts"
import { markMessageChannelInstructionConsumer, resolveMessageChannelInstructions } from "./internal/channels.ts"
import { agentInvocationCallbackContextValues } from "./invocation-context.ts"
import { boundedIdentity } from "./invocations.ts"
import { composeInstructionDocument } from "./instruction-composition.ts"
import { agentOutputInstructions, agentOutputJsonSchema, nativeAgentOutputValidationFailure, normalizeNativeAgentOutputError, validateAgentOutput } from "./internal/agent-structured-output.ts"
import { synthesizedAgentOutputSymbol } from "./internal/synthesized-agent-output.ts"
import { agentToolStreamDefaults, combineCallRecords, resolveAgentUsageRecord, sumCallUsage, workspaceFallbackFinishEvent } from "./agent-output.ts"
import { emulatedGateway, isModelEmulationRequested, languageModelRoute, resolveModelEmulation } from "./internal/agent-emulation.ts"
import { emulatedModelOverride, materializeAgentModel } from "./internal/agent-model.ts"
import { chatgptLanguageModel } from "./internal/chatgpt-model.ts"
import type { ChatGPTGateway } from "@vite-hub/gateways"
import { hasAgentTelemetryConfiguration, updateAgentTelemetryConfiguration } from "./internal/agent-telemetry.ts"
import { isAuxiliaryAgentAdapterContext } from "./internal/channels.ts"
import { ownedAgentInvocationControlId } from "./internal/agent-invocation-response-owner.ts"
import { openModelSteering, type ModelSteering } from "./internal/model-steering.ts"
import { getPluginHooks, openPluginHookTurn, pluginHookSessionId, pluginReminderMessages, preparePluginCalls, type PluginHookTurn } from "./internal/plugin-hooks.ts"
import { preparedPluginTools } from "./internal/plugin-prepared-tools.ts"
import { continueAfterStop } from "./internal/plugin-stop.ts"
import { isRuntimeRecord } from "./internal/runtime-type.ts"
import type { AgentStepLog } from "./internal/step-log.ts"
import { chatContextModelText, isChatReplyPartType } from "./internal/chat-message-header.ts"
import { inspectAgentTools } from "./tool-inspection.ts"
import { withAgentToolJsonSchema } from "./tool-schema.ts"
import {
  copyToolWithOverrides,
  prepareAgentTools,
  reportWorkspaceMaterialization,
  withAgentToolExecutionBudget,
  withAgentToolReplay,
  withPluginToolHooks,
  toJsonCompatibleValue,
  toolCallIdFromExecutionOptions,
} from "./tool-runtime.ts"
import { activeAgentInvocationScope, runInAgentInvocationScope } from "./internal/invocation-scope.ts"
import {
  aiSdkTelemetryIntegration,
  hasAgentTraceLog,
  traceAgentEvent,
} from "./trace.ts"

import type {
  AssistantContent,
  GenerateTextResult,
  ModelMessage,
  StreamTextResult,
  ToolContent,
  ToolLoopAgentSettings,
  ToolCallRepairFunction,
  ToolResultPart,
  ToolSet,
  UserContent,
} from "ai"
import type {
  AgentAdapter,
  AgentAdapterInstructions,
  AgentAdapterInstructionsValue,
  AgentAdapterMetadataContext,
  AgentAdapterRunContext,
  AgentAdapterResult,
  AgentCallSettingsInstrumentationContext,
  AgentAttachmentExecutionOptions,
  AgentModelExecutionInstrumentation,
  AgentModelExecutionOptions,
  AgentModelResolver,
  AgentModelResolverContext,
  AgentModelInstrumentationContext,
  AgentRuntimeConfig,
  AgentToolSet,
  AgentUsageRecord,
  AgentToolResolverWithWorkspace,
  MaybePromise,
} from "./types.ts"
import type { AttachmentData, AttachmentPart, Message, MessagePart } from "./messages.ts"
import type { WorkspaceName } from "@vite-hub/workspace"
import type { JSONSchema7 } from "json-schema"
import { agentDiagnostics } from "./runtime-diagnostics.ts"

export interface AiSdkAdapterOptions<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TCallOptions = unknown,
  TTools extends ToolSet = ToolSet,
  Name extends WorkspaceName = WorkspaceName,
> {
  execution?: AiSdkModelExecutionOptions<TRuntimeConfig, TCallOptions, TTools>
  /** The ChatGPT plan gateway. `model` is then a model ID. */
  gateway?: ChatGPTGateway
  instructions?: AgentAdapterInstructions<TRuntimeConfig, Name>
  model: AgentModelResolver<TRuntimeConfig, Name>
  tools?: AgentToolResolverWithWorkspace<TRuntimeConfig, Name>
}

export type AiSdkModelCallSettings<
  TCallOptions = unknown,
  TTools extends ToolSet = ToolSet,
> = Omit<ToolLoopAgentSettings<TCallOptions, TTools>, "instructions" | "model" | "tools">

export type AiSdkModelExecutionOptions<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TCallOptions = unknown,
  TTools extends ToolSet = ToolSet,
> = Omit<AgentModelExecutionOptions<TRuntimeConfig, TCallOptions>, "attachments" | "callSettings" | "workspaceFallback"> & {
  attachments?: AiSdkAttachmentOptions
  callSettings?: AiSdkModelCallSettings<TCallOptions, TTools>
  workspaceFallback?: boolean | AiSdkWorkspaceFallbackOptions
}

export type AiSdkAttachmentOptions = AgentAttachmentExecutionOptions

export interface AiSdkWorkspaceFallbackOptions {
  enabled?: boolean
  maxToolResults?: number
}

function isDataMessagePart(part: MessagePart): part is Extract<MessagePart, { type: "data" | `data-${string}` }> {
  return part.type === "data" || part.type.startsWith("data-")
}

type UserContentPart = Exclude<UserContent, string>[number]

function attachmentModelData(part: AttachmentPart): Exclude<AttachmentData, Blob> | URL | undefined {
  if (part.data && !isAttachmentBlob(part.data)) return part.data
  if (part.url) {
    try {
      const url = new URL(part.url)
      if (url.protocol === "https:") return url
    }
    catch {
      // Invalid URLs are not model input.
    }
  }
  if (isAttachmentBlob(part.data)) {
    throw agentDiagnostics.AGENT_R0004({ message: "[vitehub] toAiSdkModelMessages() cannot convert a Blob synchronously. Pass the message through a model-backed Agent Driver or provide an HTTPS URL." })
  }
  if (part.fetchData) {
    throw agentDiagnostics.AGENT_R0005({ message: "[vitehub] toAiSdkModelMessages() cannot resolve attachment callbacks synchronously. Pass the message through a model-backed Agent Driver or provide an HTTPS URL." })
  }
}

function toAttachmentModelPart(part: AttachmentPart): UserContentPart | undefined {
  const data = attachmentModelData(part)
  if (!data) return
  if (part.type === "image") {
    return { image: data, mediaType: part.mediaType, type: "image" }
  }
  return {
    data,
    filename: part.name,
    mediaType: part.mediaType,
    type: "file",
  }
}

function toUserModelMessageContent(parts: MessagePart[]): UserContent | undefined {
  const attachments = parts.flatMap(part => isAttachmentPart(part) ? [toAttachmentModelPart(part)] : []).filter((part): part is UserContentPart => !!part)
  if (!attachments.length) {
    const text = toTextModelMessageContent(parts)
    return text || undefined
  }
  const content: UserContentPart[] = []
  for (const part of parts) {
    if (isAttachmentPart(part)) {
      const attachment = toAttachmentModelPart(part)
      if (attachment) content.push(attachment)
      continue
    }
    const text = toTextModelMessageContent([part])
    if (text) content.push({ text, type: "text" })
  }
  return content.length ? content : undefined
}

function dataPartModelText(part: Extract<MessagePart, { type: "data" | `data-${string}` }>): string {
  return chatContextModelText(part) ?? JSON.stringify(part.data)
}

function toTextModelMessageContent(parts: MessagePart[]): string {
  return parts.map((part) => {
    if (part.type === "text") return part.text
    if (part.type === "error") return part.error
    if (isDataMessagePart(part)) return dataPartModelText(part)
    if (part.type === "tool-call") return JSON.stringify({ input: part.input, toolCallId: part.id, toolName: part.name, type: "tool-call" })
    if (part.type === "tool-result") return JSON.stringify({ error: part.error, output: part.output, toolCallId: part.id, toolName: part.name, type: "tool-result" })
    if (part.type === "approval-request") return JSON.stringify({ input: part.input, reason: part.reason, toolCallId: part.id, toolName: part.name, type: "approval-request" })
    if (part.type === "approval-decision") return JSON.stringify({ approved: part.approved, reason: part.reason, toolCallId: part.id, type: "approval-decision" })
    if (part.type === "source") return part.url || part.title || ""
    return ""
  }).filter(Boolean).join("\n")
}

type AssistantContentPart = Exclude<AssistantContent, string>[number]
type ToolContentPart = ToolContent[number]

function toToolResultOutput(part: Extract<MessagePart, { type: "tool-result" }>): ToolResultPart["output"] {
  if (part.error) {
    // SAFETY: AI SDK adapter normalization establishes the asserted model and result contract.
    return { type: "error-text", value: part.error } as ToolResultPart["output"]
  }
  const output = part.output ?? null
  if (typeof output === "string") {
    return { type: "text", value: output } as ToolResultPart["output"]
  }
  return { type: "json", value: toJsonCompatibleValue(output) } as ToolResultPart["output"]
}

function toToolResultModelPart(part: Extract<MessagePart, { type: "tool-result" }>): ToolResultPart {
  return {
    output: toToolResultOutput(part),
    toolCallId: part.id,
    toolName: part.name,
    type: "tool-result",
  }
}

function toApprovalResponseModelPart(part: Extract<MessagePart, { type: "approval-decision" }>): ToolContentPart {
  return {
    approvalId: part.id,
    approved: part.approved,
    reason: part.reason,
    type: "tool-approval-response",
  }
}

function toAssistantModelMessagePart(part: MessagePart): AssistantContentPart | undefined {
  if (part.type === "text") {
    return { text: part.text, type: "text" as const }
  }
  if (isDataMessagePart(part) && isChatReplyPartType(part.type)) {
    const text = dataPartModelText(part)
    return text ? { text, type: "text" as const } : undefined
  }
  if (part.type === "tool-call") {
    return {
      input: part.input ?? {},
      toolCallId: part.id,
      toolName: part.name,
      type: "tool-call" as const,
    }
  }
  if (part.type === "approval-request") {
    return {
      approvalId: part.id,
      toolCallId: part.toolCallId ?? part.id,
      type: "tool-approval-request" as const,
    }
  }
}

function pushAssistantModelMessage(messages: ModelMessage[], content: AssistantContentPart[]): void {
  if (content.length) {
    messages.push({ content, role: "assistant" })
  }
}

function pushToolModelMessage(messages: ModelMessage[], content: ToolContent): void {
  if (content.length) {
    messages.push({ content, role: "tool" })
  }
}

function toAssistantModelMessages(parts: MessagePart[]): ModelMessage[] {
  const messages: ModelMessage[] = []
  let assistantContent: AssistantContentPart[] = []
  let toolContent: ToolContent = []

  for (const part of parts) {
    if (part.type === "tool-result") {
      pushAssistantModelMessage(messages, assistantContent)
      assistantContent = []
      toolContent.push(toToolResultModelPart(part))
      continue
    }
    if (part.type === "approval-decision") {
      pushAssistantModelMessage(messages, assistantContent)
      assistantContent = []
      toolContent.push(toApprovalResponseModelPart(part))
      continue
    }
    const assistantPart = toAssistantModelMessagePart(part)
    if (assistantPart) {
      pushToolModelMessage(messages, toolContent)
      toolContent = []
      assistantContent.push(assistantPart)
    }
  }

  pushAssistantModelMessage(messages, assistantContent)
  pushToolModelMessage(messages, toolContent)
  if (messages.length) return messages

  const content = toTextModelMessageContent(parts)
  return hasModelMessageContent(content)
    ? [{ content, role: "assistant" }]
    : []
}

function toToolModelMessageContent(parts: MessagePart[]): ToolContent {
  const content: ToolContent = []

  for (const part of parts) {
    if (part.type === "tool-result") {
      content.push(toToolResultModelPart(part))
    }
    if (part.type === "approval-decision") {
      content.push(toApprovalResponseModelPart(part))
    }
  }

  return content
}

export function toAiSdkModelMessages(messages: Message[]): ModelMessage[] {
  return messages
    .flatMap((message): ModelMessage[] => {
      if (message.role === "assistant") {
        return toAssistantModelMessages(message.parts)
      }
      if (message.role === "tool") {
        const content = toToolModelMessageContent(message.parts)
        return hasModelMessageContent(content)
          ? [{ content, role: message.role } as ModelMessage]
          : []
      }
      const content = message.role === "user"
        ? toUserModelMessageContent(message.parts)
        : getMessageText(message) || toTextModelMessageContent(message.parts)
      return hasModelMessageContent(content)
        ? [{ content, role: message.role } as ModelMessage]
        : []
    })
}

function hasModelMessageContent(content: unknown): boolean {
  if (typeof content === "string") return content.trim().length > 0
  return Array.isArray(content) ? content.length > 0 : content != null
}

const defaultAiSdkAttachmentMaxBytes = 25 * 1024 * 1024

function aiSdkAttachmentMaxBytes(options: AiSdkAttachmentOptions | undefined): number {
  const maxBytes = options?.maxBytes ?? defaultAiSdkAttachmentMaxBytes
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw agentDiagnostics.AGENT_R0006({ message: "[vitehub] aiSdk({ execution: { attachments: { maxBytes } } }) must be a positive finite number." })
  }
  return maxBytes
}

function attachmentDataByteLength(data: AttachmentData | undefined): number | undefined {
  if (isAttachmentBlob(data)) return data.size
  if (isArrayBufferValue(data)) return data.byteLength
  if (isUint8ArrayValue(data)) return data.byteLength
  if (typeof data === "string") return new TextEncoder().encode(data).byteLength
}

function resolvedImageMediaType(data: AttachmentData): string | undefined {
  if (isAttachmentBlob(data) && data.type.startsWith("image/")) return data.type
  if (typeof data === "string") {
    const dataUrlMediaType = /^data:(image\/[^;,]+)[;,]/i.exec(data)?.[1]?.toLowerCase()
    if (dataUrlMediaType) return dataUrlMediaType
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4 !== 0) return
    try {
      const decoded = atob(data.slice(0, Math.min(data.length, 24)))
      return resolvedImageMediaType(Uint8Array.from(decoded, character => character.charCodeAt(0)))
    }
    catch {
      return
    }
  }
  const bytes = isArrayBufferValue(data)
    ? new Uint8Array(data)
    : isUint8ArrayValue(data) ? new Uint8Array(data) : undefined
  if (!bytes) return
  const startsWith = (signature: number[], offset = 0) =>
    signature.every((byte, index) => bytes[offset + index] === byte)
  if (startsWith([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])) return "image/png"
  if (startsWith([0xFF, 0xD8, 0xFF])) return "image/jpeg"
  if (startsWith([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || startsWith([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) return "image/gif"
  if (startsWith([0x42, 0x4D])) return "image/bmp"
  if (startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp"
  if (startsWith([0x49, 0x49, 0x2A, 0x00]) || startsWith([0x4D, 0x4D, 0x00, 0x2A])) return "image/tiff"
  if (startsWith([0x00, 0x00, 0x01, 0x00])) return "image/x-icon"
}

function assertAttachmentWithinLimit(part: AttachmentPart, byteLength: number | undefined, maxBytes: number): void {
  if (typeof byteLength === "number" && byteLength > maxBytes) {
    throw agentDiagnostics.AGENT_R0007({ message: `[vitehub] ${part.type} attachment is ${byteLength} bytes, which exceeds maxBytes (${maxBytes}).` })
  }
}

async function resolveModelAttachmentPart(part: AttachmentPart, maxBytes: number): Promise<{ byteLength: number, part?: AttachmentPart }> {
  const hasFetchData = typeof part.fetchData === "function"
  if (!hasFetchData && !isAttachmentData(part.data)) return { byteLength: 0 }
  assertAttachmentWithinLimit(part, part.size, maxBytes)
  const resolved = await resolveAttachmentData(part)
  if (hasFetchData && !isAttachmentData(resolved)) {
    throw agentDiagnostics.AGENT_R0008({ message: `[vitehub] ${part.type} attachment fetchData() did not return supported attachment data.` })
  }
  if (!resolved) return { byteLength: 0 }
  assertAttachmentWithinLimit(part, attachmentDataByteLength(resolved), maxBytes)
  const data = isAttachmentBlob(resolved)
    ? new Uint8Array(await resolved.arrayBuffer()).buffer
    : resolved
  const byteLength = attachmentDataByteLength(data) ?? 0
  assertAttachmentWithinLimit(part, byteLength, maxBytes)
  const { fetchData: _fetchData, fetchMetadata: _fetchMetadata, url: _url, ...rest } = part
  const mediaType = part.type === "image"
    ? resolvedImageMediaType(resolved) ?? resolvedImageMediaType(data)
    : undefined
  return { byteLength, part: { ...rest, data, ...(mediaType ? { mediaType } : {}) } }
}

function channelCurrentMessageId(context: AgentAdapterRunContext): string | null | undefined {
  const inputContext = context.input.context
  if (!inputContext || typeof inputContext !== "object") return
  const channel = "channel" in inputContext && inputContext.channel && typeof inputContext.channel === "object"
    ? inputContext.channel as Record<string, unknown>
    : undefined
  const message = channel?.message && typeof channel.message === "object"
    ? channel.message as Record<string, unknown>
    : undefined
  return typeof message?.id === "string" && message.id ? message.id : null
}

async function resolveModelAttachments(messages: Message[], options: AiSdkAttachmentOptions | undefined, currentMessageId?: string | null): Promise<Message[]> {
  const maxBytes = aiSdkAttachmentMaxBytes(options)
  let remainingBytes = maxBytes
  const currentMessageIndex = currentMessageId === null
    ? messages.findLastIndex(message => message.role === "user")
    : undefined
  const isHistorical = (message: Message, messageIndex: number) => currentMessageId !== undefined
    && (currentMessageId === null ? messageIndex !== currentMessageIndex : message.id !== currentMessageId)
  const resolvedParts = new Map<AttachmentPart, AttachmentPart | undefined>()
  for (const historical of [false, true]) {
    for (const [messageIndex, message] of messages.entries()) {
      if (message.role !== "user" || isHistorical(message, messageIndex) !== historical) continue
      for (const part of message.parts) {
        if (!isAttachmentPart(part)) continue
        if (!historical) {
          const resolved = await resolveModelAttachmentPart(part, remainingBytes)
          remainingBytes -= resolved.byteLength
          resolvedParts.set(part, resolved.part)
          continue
        }
        if ((!part.data && !part.fetchData) || remainingBytes <= 0) continue
        try {
          const resolved = await resolveModelAttachmentPart(part, remainingBytes)
          remainingBytes -= resolved.byteLength
          resolvedParts.set(part, resolved.part)
        } catch {
          continue
        }
      }
    }
  }
  return messages.map(message => message.role === "user"
    ? {
        ...message,
        parts: message.parts.flatMap((part): MessagePart[] => {
          if (!isAttachmentPart(part)) return [part]
          const resolved = resolvedParts.get(part)
          return resolved ? [resolved] : []
        }),
      }
    : message)
}

async function getCallInput(context: AgentAdapterRunContext, attachments?: AiSdkAttachmentOptions) {
  const base = {
    abortSignal: context.input.abortSignal,
    timeout: context.input.timeout,
    ...("options" in context.input ? { options: context.input.options } : {}),
  }

  if (context.messages.length) {
    return {
      ...base,
      messages: pluginReminderMessages(context.messages, toAiSdkModelMessages(await resolveModelAttachments(context.messages, attachments, channelCurrentMessageId(context)))),
    }
  }
  if (context.prompt) {
    return {
      ...base,
      prompt: context.prompt,
    }
  }
  return {
    ...base,
    messages: [],
  }
}

function getFallbackOptions(fallback: AiSdkModelExecutionOptions["workspaceFallback"]): Required<AiSdkWorkspaceFallbackOptions> {
  if (fallback === false) return { enabled: false, maxToolResults: 0 }
  if (fallback === true || fallback === undefined) return { enabled: true, maxToolResults: 8 }
  return {
    enabled: fallback.enabled ?? true,
    maxToolResults: fallback.maxToolResults ?? 8,
  }
}

function workspaceEvidenceText(output: unknown): string {
  return JSON.stringify(typeof output === "string" ? output.slice(0, 4000) : output).slice(0, 4000)
}

function collectToolResults(
  result: { steps?: Array<{ content?: Array<{ type: string, output?: unknown }> }> },
  maxToolResults: number,
) {
  const parts: string[] = []

  for (const step of result.steps || []) {
    for (const output of collectToolResultOutputs(step)) {
      parts.push(workspaceEvidenceText(output))
      if (parts.length >= maxToolResults) return parts
    }
  }

  return parts
}

function hasToolResults(result: { steps?: Array<{ content?: Array<{ type: string }> }> }) {
  return result.steps?.some(step => collectToolResultOutputs(step).length > 0) || false
}

function getPromptText(context: AgentAdapterRunContext) {
  if (context.prompt) return context.prompt
  const latestUserMessage = [...context.messages].reverse().find(message => message.role === "user")
  return latestUserMessage ? getMessageText(latestUserMessage) : ""
}

async function synthesizeWorkspaceFallbackFromEvidence(
  model: ToolLoopAgentSettings["model"],
  context: AgentAdapterRunContext,
  evidence: string[],
  usageCapture?: ReturnType<typeof createUsageCapture>,
  fallbackPrompt?: () => string,
) {
  if (evidence.length === 0 || context.input.abortSignal?.aborted) return undefined

  const { generateText } = await loadAiSdk()
  const budgetLimits = context.executionBudget?.snapshot().limits
  const hasBudgetConstraints = budgetLimits ? Object.values(budgetLimits).some(value => value !== undefined) : false
  if (hasBudgetConstraints) context.executionBudget?.recordRetry()
  const summary = await generateText({
    abortSignal: context.input.abortSignal,
    maxRetries: context.executionBudgetActive ? 0 : undefined,
    instructions: [
      "Answer the user's last message using only the workspace tool results.",
      "If the tool results are insufficient, say what is missing.",
      agentOutputInstructions(context.output),
      resolveMessageChannelInstructions(context.context, context),
    ].filter(Boolean).join("\n"),
    model,
    ...(usageCapture
      ? {
          onEnd: usageCapture.onEnd,
          onLanguageModelCallEnd: usageCapture.onLanguageModelCallEnd,
          onStepEnd: usageCapture.onStepEnd,
        }
      : {}),
    prompt: [
      `User message:\n${fallbackPrompt?.() ?? getPromptText(context)}`,
      `Workspace tool results:\n${evidence.join("\n\n---\n\n")}`,
    ].join("\n\n"),
  })

  const text = summary.text.trim()
  return text ? { result: summary, text } : undefined
}

function createWorkspaceFallbackEvidenceCapture(maxToolResults: number) {
  const evidence: string[] = []
  const seen = new Set<string>()
  let previous: string[] = []
  function prioritized() {
    return [...evidence, ...previous.filter(text => !seen.has(text))].slice(0, maxToolResults)
  }

  return {
    startContinuation() {
      previous = prioritized()
      evidence.length = 0
      seen.clear()
    },
    collect(event: unknown) {
      for (const output of collectToolResultOutputs(event)) {
        if (evidence.length >= maxToolResults) break
        const text = workspaceEvidenceText(output)
        if (seen.has(text)) continue
        seen.add(text)
        evidence.push(text)
      }
    },
    evidence() {
      return prioritized()
    },
  }
}

function streamEventText(event: unknown): string | undefined {
  if (typeof event === "string") return event
  if (typeof event !== "object" || event === null) return undefined
  const record = event as { delta?: unknown, text?: unknown, textDelta?: unknown, type?: unknown }
  if (record.type !== "text-delta" && record.type !== "text") return undefined
  const text = record.text ?? record.textDelta ?? record.delta
  return typeof text === "string" ? text : undefined
}

function recordFrom(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : undefined
}

function pushDefinedOutput(outputs: unknown[], output: unknown): void {
  if (output !== undefined) outputs.push(output)
}

function collectToolResultOutputs(value: unknown): unknown[] {
  const record = recordFrom(value)
  if (!record || record.preliminary === true) return []
  const type = typeof record.type === "string" ? record.type : undefined
  const outputs: unknown[] = []

  if (type === "tool-result" || type === "tool-output-available") {
    pushDefinedOutput(outputs, record.output ?? record.result)
  }
  if (type === "tool-error" || type === "tool-output-error") {
    pushDefinedOutput(outputs, record.error ?? record.errorText ?? record.output ?? record.result)
  }

  for (const key of ["content", "toolResults", "tool_outputs", "toolOutputs"]) {
    const items = record[key]
    if (!Array.isArray(items)) continue
    for (const item of items) {
      const itemRecord = recordFrom(item)
      if (!itemRecord || itemRecord.preliminary === true) continue
      if (key === "toolResults" || key === "tool_outputs" || key === "toolOutputs") {
        pushDefinedOutput(outputs, itemRecord.output ?? itemRecord.result ?? itemRecord.error ?? itemRecord.errorText)
        continue
      }
      outputs.push(...collectToolResultOutputs(itemRecord))
    }
  }

  const stepOutputs = collectToolResultOutputs(record.step)
  if (stepOutputs.length) outputs.push(...stepOutputs)

  return outputs
}

function streamToolResultOutputs(event: unknown): unknown[] {
  if (typeof event !== "object" || event === null) return []
  return collectToolResultOutputs(event)
}

function streamEventType(event: unknown): string | undefined {
  return typeof event === "object" && event !== null && typeof (event as { type?: unknown }).type === "string"
    ? (event as { type: string }).type
    : undefined
}

function finishEventReason(event: unknown): string | undefined {
  if (typeof event !== "object" || event === null) return undefined
  const record = event as { finishReason?: unknown, reason?: unknown }
  const reason = record.finishReason ?? record.reason
  return typeof reason === "string" ? reason : undefined
}

function workspaceFallbackTextEvents(text: string): unknown[] {
  return [
    { id: "workspace-fallback", type: "text-start" },
    { id: "workspace-fallback", text, type: "text-delta" },
    { id: "workspace-fallback", type: "text-end" },
  ]
}

function hasPendingToolApproval(value: unknown): boolean {
  const record = recordFrom(value)
  if (!record) return false
  if (record.type === "tool-approval-request") return record.isAutomatic !== true
  return ["content", "steps"].some((key) => {
    const items = record[key]
    return Array.isArray(items) && items.some(hasPendingToolApproval)
  })
}

function cloneStreamTextResult<T extends object>(result: T, state: { usage?: unknown }, streams: { fullStream?: AsyncIterable<unknown>, stream?: AsyncIterable<unknown> }): T {
  const usage = (key: string) => ({ configurable: true, enumerable: true, get: () => state.usage ?? Reflect.get(result, key) })
  return cloneWithPropertyDescriptors(result, {
    ...Object.fromEntries(Object.entries(streams).map(([key, stream]) => [key, teeingAsyncIterableStreamDescriptor(stream)])),
    usage: usage("usage"), totalUsage: usage("totalUsage"),
  })
}

function withWorkspaceFallbackFullStream(
  stream: AsyncIterable<unknown>,
  model: ToolLoopAgentSettings["model"],
  context: AgentAdapterRunContext,
  maxToolResults: number,
  state: { usage?: unknown },
  capturedEvidence?: () => string[],
  fallbackPrompt?: () => string,
): AsyncIterable<unknown> {
  return (async function* () {
    let text = ""
    let textAfterLastToolResult = ""
    const evidence: string[] = []
    let finishEvent: unknown
    let approvalPending = false

    for await (const event of stream) {
      approvalPending ||= hasPendingToolApproval(event)
      const eventText = streamEventText(event) || ""
      text += eventText
      textAfterLastToolResult += eventText
      const outputs = streamToolResultOutputs(event)
      for (const output of outputs) {
        if (evidence.length >= maxToolResults) break
        evidence.push(workspaceEvidenceText(output))
        textAfterLastToolResult = ""
      }
      const type = streamEventType(event)
      if (type === "finish" || type === "abort") {
        finishEvent = event
        continue
      }
      yield event
      if (type === "error") {
        // SAFETY: The object check permits reading the optional error payload of a stream event.
        const errorRecord = typeof event === "object" && event !== null ? event as { error?: unknown } : undefined
        const streamError = errorRecord?.error
        const budgetReason = context.executionBudget?.signal.reason
        const budgetTimedOut = budgetReason instanceof DOMException && budgetReason.name === "TimeoutError"
        if (isExecutionBudgetExceededError(streamError) || isExecutionBudgetExceededError(budgetReason) || budgetTimedOut) return
        if (typeof event !== "object" || (event as { recoverable?: unknown }).recoverable !== true) return
      }
    }

    const fallbackEvidence = evidence.length ? evidence : capturedEvidence?.() ?? []
    const hasFinalText = evidence.length ? textAfterLastToolResult.trim() : text.trim()
    if ((hasFinalText && finishEventReason(finishEvent) !== "tool-calls") || fallbackEvidence.length === 0 || approvalPending) {
      if (finishEvent) yield finishEvent
      return
    }

    const capture = createUsageCapture(context.executionBudget)
    const synthesized = await synthesizeWorkspaceFallbackFromEvidence(model, context, fallbackEvidence, capture, fallbackPrompt)
    const usage = await capture.usage ?? await synthesized?.result.totalUsage
    const finish = workspaceFallbackFinishEvent(finishEvent, usage, Boolean(synthesized))
    if (usage) state.usage = Promise.resolve(finish.usage)
    if (synthesized) {
      yield* workspaceFallbackTextEvents(synthesized.text)
      yield finish
      return
    }
    if (finishEvent) yield usage ? finish : finishEvent
  })()
}

function withWorkspaceFallbackStreamResult<T extends { fullStream?: AsyncIterable<unknown>, stream?: AsyncIterable<unknown> }>(
  result: T,
  model: ToolLoopAgentSettings["model"],
  context: AgentAdapterRunContext,
  fallback: Required<AiSdkWorkspaceFallbackOptions>,
  capturedEvidence?: () => string[],
  fallbackPrompt?: () => string,
): T | AsyncIterable<unknown> {
  if (!fallback.enabled) return result
  const state: { usage?: unknown } = {}
  const stream = result.stream
  const fullStream = result.fullStream
  if (stream || fullStream) {
    const wrappedStream = stream
      ? withWorkspaceFallbackFullStream(stream, model, context, fallback.maxToolResults, state, capturedEvidence, fallbackPrompt)
      : undefined
    const wrappedFullStream = fullStream
      ? fullStream === stream && wrappedStream
        ? wrappedStream
        : withWorkspaceFallbackFullStream(fullStream, model, context, fallback.maxToolResults, state, capturedEvidence, fallbackPrompt)
      : undefined
    return cloneStreamTextResult(result, state, {
      ...(wrappedStream ? { stream: wrappedStream } : {}),
      ...(wrappedFullStream ? { fullStream: wrappedFullStream } : {}),
    })
  }
  if (isAsyncIterable(result)) {
    return withWorkspaceFallbackFullStream(result, model, context, fallback.maxToolResults, state, capturedEvidence, fallbackPrompt)
  }
  return result
}

async function resolveValue<T>(value: T | ((context: AgentAdapterMetadataContext) => MaybePromise<T>), context: AgentAdapterMetadataContext): Promise<T> {
  return typeof value === "function" ? await (value as (context: AgentAdapterMetadataContext) => MaybePromise<T>)(context) : value
}

function joinInstructions(...parts: Array<AgentAdapterInstructionsValue | undefined>) {
  return parts
    .flatMap(part => Array.isArray(part) ? part : [part])
    .map(part => part?.trim())
    .filter(Boolean)
    .join("\n\n")
}

async function resolveInstructions(options: AiSdkAdapterOptions, context: AgentAdapterMetadataContext) {
  return await resolveAgentInstructions(options.instructions, context)
}

async function composeInstructions(
  instructions: string,
  context: AgentAdapterMetadataContext,
  workspace?: Record<string, unknown>,
  literal?: string,
) {
  return await composeInstructionDocument(instructions, { literal, context: context.context.toJSON(), workspace })
}

async function resolveTools(options: AiSdkAdapterOptions, context: AgentAdapterMetadataContext, reportToolStep?: AgentAdapterRunContext["toolStepReporter"]) {
  if (!options.tools) return undefined
  // SAFETY: The tools option is a tool set or a resolver of one, and resolveValue returns the tool set it resolves to.
  const resolved = await resolveValue(options.tools as never, context) as AgentToolSet | undefined
  return prepareAgentTools(resolved || {}, { normalizeSchema: withAgentToolJsonSchema, reportToolStep })
}

const defaultToolInputSchemaJson = {
  additionalProperties: false,
  properties: {},
  type: "object",
} as const

function prepareAiSdkTools(
  tools: AgentToolSet,
  capture: ReturnType<typeof createWorkspaceFallbackEvidenceCapture> | undefined,
  createJsonSchema: (schema: JSONSchema7) => unknown,
): AgentToolSet {
  let defaultToolInputSchema: unknown
  let changed = false
  const next: Record<string, AgentToolSet[string]> = Object.create(null)
  for (const [name, tool] of Object.entries(tools)) {
    if (!tool || typeof tool !== "object") {
      next[name] = tool
      continue
    }
    const overrides: { execute?: AgentToolSet[string]["execute"], inputSchema?: unknown } = {}
    let hasOverrides = false
    const execute = typeof tool.execute === "function" ? tool.execute : undefined
    if (execute) {
      overrides.execute = async (input, ...args) => {
        try {
          const scope = activeAgentInvocationScope()
          const toolCallId = toolCallIdFromExecutionOptions(args[0])
          const output = scope && toolCallId
            ? await runInAgentInvocationScope({ ...scope, toolCallId }, () => execute.call(tool, input, ...args))
            : await execute.call(tool, input, ...args)
          capture?.collect({ output, toolName: name, type: "tool-result" })
          return output
        }
        catch (error) {
          if (capture) capture.collect({ error: formatRuntimeDiagnosticError(error), toolName: name, type: "tool-error" })
          const errorName = readAgentErrorProperty(error, "name")
          const code = readAgentErrorProperty(error, "code")
          const why = readAgentErrorProperty(error, "why")
          if (typeof errorName === "string"
            && (typeof why === "string" || typeof code === "string" && errorName === code)) {
            throw agentDiagnostics.AGENT_R0009({ message: formatRuntimeDiagnosticError(error), cause: error })
          }
          throw error
        }
      }
      hasOverrides = true
    }
    const record = tool as { inputSchema?: unknown, type?: unknown }
    if (record.type !== "provider" && record.type !== "provider-defined") {
      if (record.inputSchema != null) {
        const inputSchema = record.inputSchema
        if (typeof inputSchema === "object" && !isStandardSchemaInput(inputSchema) && !Object.hasOwn(inputSchema, "jsonSchema")) {
          overrides.inputSchema = createJsonSchema(inputSchema as JSONSchema7)
          hasOverrides = true
        }
      }
      else {
        defaultToolInputSchema ??= createJsonSchema(defaultToolInputSchemaJson)
        overrides.inputSchema = defaultToolInputSchema
        hasOverrides = true
      }
    }
    if (hasOverrides) {
      // SAFETY: The overrides replace only execute and/or inputSchema while preserving the tool contract.
      next[name] = copyToolWithOverrides(tool, overrides) as AgentToolSet[string]
      changed = true
    }
    else {
      next[name] = tool
    }
  }
  return changed ? next : tools
}

function isStandardSchemaInput(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false
  if (Object.hasOwn(value, "~standard")) return true
  if (!("~standard" in value)) return false
  const marker = value["~standard"]
  if (typeof marker !== "object" || marker === null) return false
  const versionDescriptor = Object.getOwnPropertyDescriptor(marker, "version")
  const validateDescriptor = Object.getOwnPropertyDescriptor(marker, "validate")
  let version: unknown
  let validate: unknown
  try {
    version = versionDescriptor && ("value" in versionDescriptor
      ? versionDescriptor.value
      : versionDescriptor.get?.call(marker))
    validate = validateDescriptor && ("value" in validateDescriptor
      ? validateDescriptor.value
      : validateDescriptor.get?.call(marker))
  } catch {
    return false
  }
  return version === 1 && typeof validate === "function"
}

function createAiSdkRuntimeContext(context: AgentAdapterRunContext) {
  const { runtimeConfig: _runtimeConfig, ...runtime } = context.runtime
  return {
    ...runtime,
    context: context.context,
    input: context.input,
    invoker: context.invoker,
    run: context.runtime.run,
  }
}

function withRuntimeContext(settings: Record<string, unknown>, context: AgentAdapterRunContext): Record<string, unknown> {
  const runtimeContext = createAiSdkRuntimeContext(context)
  const existing = settings.runtimeContext
  const {
    onRunStepFinish: _onRunStepFinish,
    onRunToolCallFinish: _onRunToolCallFinish,
    onRunToolCallStart: _onRunToolCallStart,
    ...rest
  } = settings
  return {
    ...rest,
    runtimeContext: existing && typeof existing === "object"
      ? { ...runtimeContext, ...(existing as Record<string, unknown>) }
      : runtimeContext,
  }
}

const MODEL_TOKEN_BYTES_ESTIMATE = 4

function usageTokenCount(usage: unknown, key: "inputTokens" | "outputTokens"): number | undefined {
  if (!usage || typeof usage !== "object") return
  const value = (usage as Record<string, unknown>)[key]
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.ceil(value)
  if (value && typeof value === "object") {
    const total = (value as Record<string, unknown>).total
    if (typeof total === "number" && Number.isFinite(total) && total >= 0) return Math.ceil(total)
  }
}

function createUsageCapture(executionBudget?: ExecutionBudget) {
  let captured = false
  let capturedUsage: unknown
  let metadataSource: unknown
  let observedInputTokens = 0
  let observedOutputTokens = 0
  let modelCallObserved = false
  const seenEvents = new WeakSet<object>()

  const accountUsage = (usage: unknown, cumulative = false) => {
    const inputTokens = usageTokenCount(usage, "inputTokens")
    const outputTokens = usageTokenCount(usage, "outputTokens")
    if (inputTokens !== undefined) {
      const delta = cumulative ? inputTokens - observedInputTokens : inputTokens
      if (delta > 0) executionBudget?.recordInputBytes(delta * MODEL_TOKEN_BYTES_ESTIMATE)
      if (cumulative) observedInputTokens = Math.max(observedInputTokens, inputTokens)
      else observedInputTokens += inputTokens
    }
    if (outputTokens !== undefined) {
      const delta = cumulative ? outputTokens - observedOutputTokens : outputTokens
      if (delta > 0) executionBudget?.recordOutputBytes(delta * MODEL_TOKEN_BYTES_ESTIMATE)
      if (cumulative) observedOutputTokens = Math.max(observedOutputTokens, outputTokens)
      else observedOutputTokens += outputTokens
    }
  }

  const accountEvent = (event: unknown, usage: unknown, cumulative = false) => {
    if (event && typeof event === "object") {
      if (seenEvents.has(event)) return
      seenEvents.add(event)
    }
    accountUsage(usage, cumulative)
  }

  const capture = (event: unknown) => {
    const record = typeof event === "object" && event !== null ? event as { totalUsage?: unknown, usage?: unknown } : undefined
    const usage = record?.totalUsage ?? record?.usage
    if (usage === undefined) return undefined
    capturedUsage = usage
    metadataSource = event
    captured = true
    return usage
  }

  return {
    async onEnd(event: unknown) {
      capture(event)
      const record = typeof event === "object" && event !== null ? event as { totalUsage?: unknown, usage?: unknown } : undefined
      if (record?.totalUsage !== undefined) accountEvent(event, record.totalUsage, true)
      else if (!modelCallObserved) accountEvent(event, capturedUsage)
    },
    async onStepEnd(event: unknown) {
      capture(event)
    },
    async onLanguageModelCallEnd(event: unknown) {
      const eventUsage = capture(event)
      modelCallObserved = true
      accountEvent(event, eventUsage)
    },
    get captured() {
      return captured
    },
    get usage() {
      return captured ? Promise.resolve(capturedUsage) : undefined
    },
    get usageSource() {
      return captured ? { ...(metadataSource as Record<string, unknown>), usage: capturedUsage } : undefined
    },
  }
}

async function combinedCapturedUsage(captures: ReturnType<typeof createUsageCapture>[]): Promise<unknown> {
  const usages = await Promise.all(captures.flatMap(capture => capture.usage ? [capture.usage] : []))
  return sumCallUsage(usages)
}

function withCapturedUsage(result: unknown, captures: ReturnType<typeof createUsageCapture> | ReturnType<typeof createUsageCapture>[]): unknown {
  const captureList = Array.isArray(captures) ? captures : [captures]
  const usage = captureList.some(capture => capture.captured) ? combinedCapturedUsage(captureList) : undefined
  if (result && typeof result === "object") {
    const record = result as Record<string, unknown>
    const resultUsage = record.usage
    const totalUsage = record.totalUsage
    Object.defineProperty(record, "usage", {
      configurable: true,
      enumerable: true,
      get() {
        return usage ?? resultUsage
      },
    })
    if (totalUsage !== undefined) {
      Object.defineProperty(record, "totalUsage", {
        configurable: true,
        enumerable: true,
        get() {
          return usage ?? totalUsage
        },
      })
    }
    return result
  }

  if (usage === undefined) return result

  return {
    raw: result,
    text: typeof result === "string" ? result : undefined,
    usage,
  }
}

async function combinedUsageRecord(
  calls: Array<{ capture: ReturnType<typeof createUsageCapture>, result?: unknown }>,
  usage: unknown,
): Promise<AgentUsageRecord | undefined> {
  const records = (await Promise.all(calls.map(({ capture, result }) => resolveAgentUsageRecord(
    result === undefined ? capture.usageSource : withCapturedUsage(result, capture),
  )))).filter((record): record is AgentUsageRecord => Boolean(record))
  return combineCallRecords(records, await usage)
}

function readModelString(value: unknown, ...keys: string[]): string | undefined {
  if (!value || typeof value !== "object") return
  const record = value as Record<string, unknown>
  for (const key of keys) {
    const item = record[key]
    if (typeof item === "string" && item) return item
  }
}

function withResolvedModelMetadata(result: unknown, model: unknown): unknown {
  const modelId = readModelString(model, "modelId", "model")
  const provider = readModelString(model, "provider", "providerId")
  if ((modelId === undefined && provider === undefined) || !result || typeof result !== "object") {
    return result
  }

  const record = result as Record<string, unknown>
  if (modelId !== undefined && record.modelId === undefined) {
    Object.defineProperty(record, "modelId", {
      configurable: true,
      enumerable: true,
      value: modelId,
    })
  }
  if (provider !== undefined && record.provider === undefined) {
    Object.defineProperty(record, "provider", {
      configurable: true,
      enumerable: true,
      value: provider,
    })
  }
  return result
}

function arrayFrom(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  return value === undefined ? [] : [value]
}

function tracedToolCallback<T>(callback: unknown, trace: ((event: T) => PromiseLike<void> | void) | undefined) {
  return async (event: T) => {
    if (typeof callback === "function") await callback(event)
    await trace?.(event)
  }
}

function withViteHubTelemetry(settings: Record<string, unknown>, context: AgentAdapterRunContext, tools: AgentToolSet | undefined): Record<string, unknown> {
  if (!hasAgentTraceLog(context)) return settings
  const existing = (settings.telemetry || settings.experimental_telemetry || {}) as {
    integrations?: unknown
    isEnabled?: boolean
    recordInputs?: boolean
    recordOutputs?: boolean
  }
  const globalIntegrations = Array.isArray((globalThis as { AI_SDK_TELEMETRY_INTEGRATIONS?: unknown[] }).AI_SDK_TELEMETRY_INTEGRATIONS)
    ? (globalThis as { AI_SDK_TELEMETRY_INTEGRATIONS?: unknown[] }).AI_SDK_TELEMETRY_INTEGRATIONS!
    : []
  const integrations = existing.integrations === undefined ? globalIntegrations : arrayFrom(existing.integrations)
  const { onToolExecutionStart, onToolExecutionEnd, ...modelTelemetry } = aiSdkTelemetryIntegration({
    context: context.context,
    driverContributions: context.driverContributions,
    input: context.input,
    invoker: context.invoker,
    run: context.runtime.run,
    runtime: context.runtime,
  }, agentToolStreamDefaults(tools))
  const telemetry = {
    ...existing,
    integrations: [...integrations, modelTelemetry],
    isEnabled: existing.isEnabled ?? true,
    recordInputs: existing.recordInputs ?? false,
    recordOutputs: existing.recordOutputs ?? false,
  }

  return {
    ...settings,
    ...(telemetry.isEnabled ? {
      onToolExecutionStart: tracedToolCallback(settings.onToolExecutionStart ?? settings.experimental_onToolCallStart, onToolExecutionStart),
      onToolExecutionEnd: tracedToolCallback(settings.onToolExecutionEnd ?? settings.experimental_onToolCallFinish, onToolExecutionEnd),
    } : {}),
    telemetry,
  }
}

function modelExecutionInstrumentation(
  options: AiSdkAdapterOptions,
  context: AgentAdapterRunContext,
): AgentModelExecutionInstrumentation[] {
  const instrumentation = options.execution?.instrumentation
  return [
    ...(instrumentation ? [instrumentation as AgentModelExecutionInstrumentation] : []),
    ...(context.modelExecutionInstrumentation || []),
  ]
}

async function instrumentModel(
  model: unknown,
  instrumentations: AgentModelExecutionInstrumentation[],
  context: AgentModelInstrumentationContext,
) {
  let current = model
  for (const instrumentation of instrumentations) {
    current = await instrumentation.model?.({ ...context, model: current }) ?? current
  }
  return current
}

async function instrumentCallSettings(
  callSettings: Record<string, unknown>,
  instrumentations: AgentModelExecutionInstrumentation[],
  context: Omit<AgentCallSettingsInstrumentationContext, "callSettings">,
) {
  let current = callSettings
  let patch: Record<string, unknown> | undefined
  for (const instrumentation of instrumentations) {
    const next = await instrumentation.callSettings?.({ ...context, callSettings: { ...current } })
    if (!next) continue
    patch = { ...patch, ...next }
    current = { ...current, ...next }
  }
  return patch
}

function copyCallSettings(settings: Record<string, unknown> | undefined): Record<string, unknown> {
  const copy = { ...settings }
  const providers = settings?.providerOptions
  if (!providers || typeof providers !== "object") return copy
  copy.providerOptions = Object.fromEntries(Object.entries(providers).map(([name, value]) => [
    name,
    value && typeof value === "object" ? { ...value } : value,
  ]))
  return copy
}

function withoutToolCallSettings(settings: Record<string, unknown>): Record<string, unknown> {
  const {
    activeTools: _activeTools,
    experimental_refineToolInput: _experimentalRefineToolInput,
    experimental_repairToolCall: _experimentalRepairToolCall,
    onToolExecutionEnd: _onToolExecutionEnd,
    onToolExecutionStart: _onToolExecutionStart,
    prepareStep: _prepareStep,
    repairToolCall: _repairToolCall,
    toolApproval: _toolApproval,
    toolChoice: _toolChoice,
    toolOrder: _toolOrder,
    tools: _tools,
    ...rest
  } = settings
  return rest
}

function withoutRepairConversationSettings(settings: Record<string, unknown>): Record<string, unknown> {
  const {
    instructions: _instructions,
    messages: _messages,
    prompt: _prompt,
    ...rest
  } = withoutToolCallSettings(settings)
  return rest
}

function outputRepairPrompt(text: string, error: Error, evidence: string[] = []): string {
  const cause = error.cause instanceof Error ? error.cause.message : undefined
  return [
    "Correct the invalid final Agent output below.",
    "Return only the corrected JSON value. Do not repeat completed work.",
    `Validation error: ${cause || error.message}`,
    `Invalid output: ${JSON.stringify(text)}`,
    ...(evidence.length ? [`Completed tool results:\n${evidence.join("\n\n---\n\n")}`] : []),
  ].join("\n\n")
}

function toolCallRepairPrompt(toolCall: { input: unknown, toolName: string }, schema: JSONSchema7, error: Error): string {
  return [
    `Correct the invalid arguments for the tool "${toolCall.toolName}".`,
    "Return only arguments that match the tool schema. Do not choose another tool.",
    `Validation error: ${error.message}`,
    `Invalid arguments: ${JSON.stringify(toolCall.input)}`,
    `Tool schema: ${JSON.stringify(schema)}`,
  ].join("\n\n")
}

function outputMaxAttempts(output: AgentAdapterRunContext["output"]): number {
  const maxAttempts = output?.maxAttempts ?? 3
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw agentDiagnostics.AGENT_R0010({ message: "[vitehub] Agent output maxAttempts must be a positive integer." })
  }
  return maxAttempts
}

function openAgentSteering(context: AgentAdapterRunContext): { plugins?: PluginHookTurn, steering?: ModelSteering } {
  if (isAuxiliaryAgentAdapterContext(context)) return {}
  const invocationId = ownedAgentInvocationControlId(context.runtime)
  const hooks = getPluginHooks(context.context)
  if (!invocationId && !hooks) return {}
  let plugins: PluginHookTurn | undefined
  const steering = openModelSteering(invocationId, {
    review: hooks && (text => plugins!.review(text)),
  })
  plugins = hooks && openPluginHookTurn(hooks, {
    addContext: steering.inject,
    cwd: context.workspace ? "/workspace" : process.cwd(),
    newSession: !context.messages.some(message => message.role === "assistant"),
    sessionId: pluginHookSessionId(context),
    signal: context.input.abortSignal,
  })
  context.input.abortSignal?.addEventListener("abort", steering.close, { once: true })
  return { plugins, steering }
}

function withEmulatedModelOverrides(settings: Record<string, unknown>, context: AgentModelResolverContext, emulatedModels: readonly unknown[]): Record<string, unknown> {
  const wrap = (prepare: unknown) => typeof prepare === "function"
    ? async (...args: unknown[]) => {
        const prepared: unknown = await Reflect.apply(prepare, undefined, args)
        if (typeof prepared !== "object" || prepared === null || !("model" in prepared)) return prepared
        const model = prepared.model
        if (model === undefined || emulatedModels.includes(model)) return prepared
        return { ...prepared, model: await emulatedModelOverride(model, context) }
      }
    : prepare
  return {
    ...settings,
    ...(settings.prepareCall === undefined ? {} : { prepareCall: wrap(settings.prepareCall) }),
    ...(settings.prepareStep === undefined ? {} : { prepareStep: wrap(settings.prepareStep) }),
  }
}

type EmulationSource = "gateway" | "switch"

function isHostedTool(tool: unknown): boolean {
  return typeof tool === "object" && tool !== null && Reflect.get(tool, "type") === "provider"
}

function createEmulatorToolFilter(context: AgentAdapterRunContext, source: EmulationSource) {
  const traced = new Set<string>()
  const dropped = new Set<string>()
  const warn = async (key: string, diagnostic: { code: string, fix?: unknown, message: string }, attributes: Record<string, string> = {}) => {
    if (traced.has(key)) return
    traced.add(key)
    await traceAgentEvent({
      context: context.context,
      driverContributions: context.driverContributions,
      input: context.input,
      invoker: context.invoker,
      run: context.runtime.run,
      runtime: context.runtime,
    }, {
      attributes: {
        "diagnostic.code": diagnostic.code,
        ...(typeof diagnostic.fix === "string" ? { "diagnostic.fix": diagnostic.fix } : {}),
        "diagnostic.message": diagnostic.message,
        ...attributes,
      },
      name: "agent.diagnostic.warning",
      type: "policy",
    })
  }
  const tools = async <TTool>(set: Readonly<Record<string, TTool>>): Promise<Record<string, TTool>> => {
    const kept: Record<string, TTool> = {}
    for (const [name, tool] of Object.entries(set)) {
      if (!isHostedTool(tool)) {
        kept[name] = tool
        continue
      }
      dropped.add(name)
      const id = Reflect.get(tool as object, "id")
      const label = typeof id === "string" ? id : name
      await warn(`tool:${name}`, agentDiagnostics.AGENT_MODELS_EMULATE_PROVIDER_TOOL_DROPPED({ source, tool: label }), { "tool.id": label, "tool.name": name })
    }
    return kept
  }
  return {
    tools,
    prepareCall: (prepare: unknown) => async (input: Record<string, unknown>) => {
      // SAFETY: AI SDK passes prepareCall the call arguments and accepts the returned arguments.
      const prepared = typeof prepare === "function" ? await prepare(input) as Record<string, unknown> | undefined : undefined
      const call = prepared ?? input
      const callTools = call.tools && typeof call.tools === "object" ? await tools(call.tools as Record<string, unknown>) : undefined
      const remaining = Object.keys(callTools ?? {})
      const prepareStep = call.prepareStep
      return {
        ...call,
        ...(callTools ? { tools: remaining.length ? callTools : undefined } : {}),
        prepareStep: async (stepInput: unknown) => {
          // SAFETY: AI SDK passes prepareStep the step state and accepts the returned step settings.
          const step = typeof prepareStep === "function" ? await prepareStep(stepInput) as Record<string, unknown> | undefined : undefined
          const choice = step?.toolChoice ?? call.toolChoice
          const activeTools = step?.activeTools ?? call.activeTools
          const named = typeof choice === "object" && choice !== null ? Reflect.get(choice, "toolName") : undefined
          const unsatisfiable = typeof named === "string"
            ? dropped.has(named) && !remaining.includes(named)
            : choice === "required" && dropped.size > 0 && !remaining.some(name => !Array.isArray(activeTools) || activeTools.includes(name))
          if (!unsatisfiable) return step
          const label = typeof named === "string" ? `the tool "${named}"` : "\"required\""
          await warn(`choice:${label}`, agentDiagnostics.AGENT_MODELS_EMULATE_TOOL_CHOICE_RELAXED({ choice: label, source }))
          return { ...step, toolChoice: "auto" }
        },
      }
    },
  }
}

async function stepLogDefinition(model: unknown, tools: Record<string, unknown>): Promise<string> {
  const identity = isRuntimeRecord(model) ? [model.provider, model.modelId] : model
  const visibleTools = inspectAgentTools(tools)?.map(({ inputSchema, name }) => [name, inputSchema])
  return await boundedIdentity(JSON.stringify([identity, visibleTools]))
}

async function createAgent(
  options: AiSdkAdapterOptions,
  context: AgentAdapterRunContext,
  fallbackCapture?: ReturnType<typeof createWorkspaceFallbackEvidenceCapture>,
  { plugins, steering }: ReturnType<typeof openAgentSteering> = {},
  stepLog?: AgentStepLog,
  initialMessages?: ModelMessage[],
  materialize = false,
) {
  const aiSdk = await loadAiSdk()
  const { ToolLoopAgent, isStepCount, jsonSchema } = aiSdk
  const execution = options.execution
  const { runtimeConfig: _runtimeConfig, ...runtime } = context.runtime
  const metadataContext = {
    ...agentInvocationCallbackContextValues(context.context),
    ...runtime,
    context: context.context,
    fs: context.workspace?.fs,
    invoker: context.invoker,
    workspace: context.workspace,
  } as AgentAdapterMetadataContext
  const modelContext = {
    ...metadataContext,
    runtimeConfig: context.runtime.runtimeConfig,
  } as AgentModelResolverContext
  const model = await materializeAgentModel(options.gateway
    ? chatgptLanguageModel(options.gateway, String(options.model), { ...modelContext, abortSignal: context.input.abortSignal })
    : await resolveValue(options.model as never, modelContext), modelContext)
  const emulated = resolveModelEmulation(modelContext)
  const instrumentations = modelExecutionInstrumentation(options, context)
  const instrumentedDriverModel = instrumentations.length
    ? await instrumentModel(model, instrumentations, { ...runtime, context: context.context, invoker: context.invoker, model, run: context.runtime.run })
    : model
  const observedModel = emulated && instrumentedDriverModel !== model
    ? await emulatedModelOverride(instrumentedDriverModel, modelContext)
    : instrumentedDriverModel
  const wrapLanguageModel = context.executionBudgetActive ? aiSdk.wrapLanguageModel : undefined
  if (context.executionBudgetActive && typeof wrapLanguageModel !== "function") {
    throw agentDiagnostics.AGENT_EXECUTION_BUDGET_AI_SDK_UNSUPPORTED()
  }
  const instructions = await composeInstructions(
    joinInstructions(
      await resolveInstructions(options, metadataContext),
      context.instructionParts?.template ?? context.instructions,
      resolveMessageChannelInstructions(context.context, context),
      agentOutputInstructions(context.output),
    ),
    metadataContext,
    context.workspaceInstructionBindings,
    context.instructionParts?.literal,
  ) || undefined
  const adapterTools = await resolveTools(options, metadataContext, context.toolStepReporter)
  const combinedTools = adapterTools ? { ...context.tools, ...adapterTools } : (context.tools ?? {})
  const resolvedTools = prepareAiSdkTools(withPluginToolHooks(combinedTools, plugins, context.input.abortSignal), fallbackCapture, jsonSchema)
  const emulatorTools = languageModelRoute(model)?.gateway === emulatedGateway
    ? createEmulatorToolFilter(context, isModelEmulationRequested(modelContext) ? "switch" : "gateway")
    : undefined
  const providerTools = context.providerTools?.length
    ? Object.fromEntries(context.providerTools.map(tool => [tool.name, {
        args: tool.args || {},
        id: tool.id,
        name: tool.name,
        type: "provider",
      }]))
    : undefined
  const modelTools = providerTools ? { ...resolvedTools, ...providerTools } : resolvedTools
  const loggedSteps = stepLog && typeof aiSdk.wrapLanguageModel === "function" && await stepLog.begin(await stepLogDefinition(model, modelTools)) ? stepLog : undefined
  const toolSet = withAgentToolReplay(withAgentToolExecutionBudget(emulatorTools ? await emulatorTools.tools(modelTools) : modelTools, context.executionBudgetActive ? context.executionBudget : undefined), loggedSteps)
  if (!isAuxiliaryAgentAdapterContext(context) && hasAgentTelemetryConfiguration(context.context)) {
    const inspectedTools = inspectAgentTools(toolSet)
    const telemetryModel = model && typeof model === "object" ? model as { modelId?: unknown, provider?: unknown } : undefined
    await updateAgentTelemetryConfiguration(context.context, {
      driver: {
        model: {
          ...(languageModelRoute(model)?.gateway === emulatedGateway ? { gateway: emulatedGateway } : {}),
          ...(typeof telemetryModel?.modelId === "string" ? { id: telemetryModel.modelId } : {}),
          ...(typeof telemetryModel?.provider === "string" ? { provider: telemetryModel.provider } : {}),
        },
      },
      ...(instructions ? { instructions: [instructions] } : {}),
      ...(inspectedTools ? { tools: inspectedTools } : {}),
    })
  }
  const {
    instructions: _instructions,
    execution: _execution,
    model: _model,
    tools: _tools,
  } = options
  const stepLimit = execution?.stepLimit
  const baseCallSettings = copyCallSettings(execution?.callSettings)
  const instrumentedCallSettings = await instrumentCallSettings(baseCallSettings, instrumentations, {
    ...runtime,
    context: context.context,
    input: context.input,
    invoker: context.invoker,
    model: observedModel,
    run: context.runtime.run,
    ...(Object.keys(toolSet).length ? { tools: toolSet as AgentToolSet } : {}),
  })
  const settings = instrumentedCallSettings ? { ...baseCallSettings, ...instrumentedCallSettings } : baseCallSettings
  const executionBudget = context.executionBudgetActive ? context.executionBudget : undefined
  const instrumentedModel = executionBudget && wrapLanguageModel
    ? wrapLanguageModel({
        model: observedModel as Parameters<typeof aiSdk.wrapLanguageModel>[0]["model"],
        middleware: executionBudgetMiddleware(executionBudget, typeof settings.maxRetries === "number" ? settings.maxRetries : undefined),
      })
    : observedModel
  // SAFETY: The instrumented model keeps the language model contract of the model that the caller gave.
  const agentModel = loggedSteps ? aiSdk.wrapLanguageModel({ model: instrumentedModel as never, middleware: loggedSteps.middleware }) : instrumentedModel
  const budgetedSettings = context.executionBudgetActive ? { ...settings, maxRetries: 0 } : settings
  const convertedOutputSchema = context.output && context.nativeStructuredOutput !== false ? agentOutputJsonSchema(context.output.schema) : undefined
  const outputSchema = convertedOutputSchema?.type === "object" ? convertedOutputSchema : undefined
  const nativeOutput = outputSchema ? aiSdk.Output.object({ schema: jsonSchema(outputSchema) }) : undefined
  const runtimeSettings = withRuntimeContext(withViteHubTelemetry(budgetedSettings, context, resolvedTools), context)
  const modelSettings = emulated ? withEmulatedModelOverrides(runtimeSettings, modelContext, [model, observedModel, instrumentedModel]) : runtimeSettings
  const commonSettings = emulatorTools
    ? { ...modelSettings, prepareCall: emulatorTools.prepareCall(modelSettings.prepareCall) }
    : modelSettings
  const repairSettings = withoutToolCallSettings(modelSettings)
  const prepareCall = modelSettings.prepareCall
  const prepareRepairCall = typeof prepareCall === "function"
    ? async (input: Record<string, unknown>) => ({
        ...withoutRepairConversationSettings(await prepareCall(input as never) as Record<string, unknown>),
        ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
      })
    : undefined
  const auxiliaryCalls: Array<{ capture: ReturnType<typeof createUsageCapture>, result?: unknown }> = []
  function trackCall(capture: ReturnType<typeof createUsageCapture>) {
    const call: typeof auxiliaryCalls[number] = { capture }
    auxiliaryCalls.push(call)
    return call
  }
  let repairBudgetError: ExecutionBudgetExceededError | undefined
  const guardedModel = typeof observedModel === "object"
    ? new Proxy(instrumentedModel as object, {
        get(target, property, receiver) {
          const value = Reflect.get(target, property, receiver)
          if (typeof value !== "function" || property !== "doGenerate" && property !== "doStream") return value
          return (...args: unknown[]) => {
            if (repairBudgetError) throw repairBudgetError
            return Reflect.apply(value, target, args)
          }
        },
      })
    : observedModel
  const builtInRepairToolCall: ToolCallRepairFunction<ToolSet> | undefined = Object.keys(toolSet).length
    ? async ({ error, inputSchema, toolCall, tools }) => {
        if (toolCall.providerExecuted || !Object.hasOwn(tools, toolCall.toolName)) return null
        try {
          const schema = await inputSchema({ toolName: toolCall.toolName })
          const usageCapture = createUsageCapture(context.executionBudget)
          const call = trackCall(usageCapture)
          // SAFETY: AI SDK adapter normalization establishes the ToolLoopAgent settings contract assembled below.
          const toolRepairAgent = new ToolLoopAgent({
            ...repairSettings,
            instructions,
            // SAFETY: AI SDK adapter normalization establishes the asserted model contract.
            model: instrumentedModel as never,
            output: aiSdk.Output.object({ schema: jsonSchema(schema) }),
            ...(prepareRepairCall ? { prepareCall: prepareRepairCall } : {}),
            stopWhen: isStepCount(1),
          } as never)
          context.executionBudget?.recordRetry()
          const result = await toolRepairAgent.generate({
            abortSignal: context.input.abortSignal,
            onEnd: usageCapture.onEnd,
            onLanguageModelCallEnd: usageCapture.onLanguageModelCallEnd,
            onStepEnd: usageCapture.onStepEnd,
            prompt: toolCallRepairPrompt(toolCall, schema, error),
          } as never)
          call.result = result
          return { ...toolCall, input: JSON.stringify(result.output) }
        }
        catch (error) {
          if (isExecutionBudgetExceededError(error)) {
            throw error
          }
          context.input.abortSignal?.throwIfAborted()
          return null
        }
      }
    : undefined
  const configuredRepairToolCall = commonSettings.repairToolCall ?? commonSettings.experimental_repairToolCall
  const customRepairToolCall = execution?.repairToolCall === false
    ? undefined
    : typeof execution?.repairToolCall === "function"
      ? execution.repairToolCall
      : configuredRepairToolCall
  const repair = execution?.repairToolCall === false
    ? undefined
    : customRepairToolCall
      ? async (input: Parameters<ToolCallRepairFunction<ToolSet>>[0]) => {
          context.executionBudget?.recordRetry()
          // SAFETY: Repair selection admits only callable AI SDK repair callbacks.
          return await (customRepairToolCall as ToolCallRepairFunction<ToolSet>)(input)
        }
      : builtInRepairToolCall
  const repairToolCall: ToolCallRepairFunction<ToolSet> | undefined = loggedSteps && repair
    ? async input => await loggedSteps.repair(input.toolCall.toolCallId, async () => await repair(input))
    : repair
  const maxOutputAttempts = context.output && context.nativeStructuredOutput !== false
    ? outputMaxAttempts(context.output)
    : 1
  const repairAgent = maxOutputAttempts > 1
    ? new ToolLoopAgent({
        ...repairSettings,
        instructions,
        model: instrumentedModel as never,
        ...(nativeOutput ? { output: nativeOutput } : {}),
        ...(prepareRepairCall ? { prepareCall: prepareRepairCall } : {}),
        stopWhen: isStepCount(1),
      } as never)
    : undefined
  const repairOutput = repairAgent
    ? async (failure: { error: Error, evidence?: string[], text: string }, callInput: Record<string, unknown> | (() => Record<string, unknown>)): Promise<AgentAdapterResult> => {
        let latestFailure = failure
        for (let attempt = 1; attempt < maxOutputAttempts; attempt += 1) {
          const resolvedCallInput = typeof callInput === "function" ? callInput() : callInput
          const { messages: _messages, options: _options, prompt: _prompt, ...repairCallInput } = resolvedCallInput
          let repairResult: AgentAdapterResult | undefined
          try {
            context.executionBudget?.recordRetry()
            repairResult = await repairAgent.generate({
              ...repairCallInput,
              ...("options" in resolvedCallInput ? { options: resolvedCallInput.options } : {}),
              prompt: outputRepairPrompt(latestFailure.text, latestFailure.error, latestFailure.evidence),
            } as never)
            await validateAgentOutput(context.output!, repairResult)
            return repairResult
          }
          catch (repairError) {
            const repairedFailure = await nativeAgentOutputValidationFailure(context.output, repairError)
            const code = repairError !== null && typeof repairError === "object"
              ? Reflect.get(repairError, "code")
              : undefined
            if (!repairedFailure && code !== "AGENT_OUTPUT_INVALID_JSON" && code !== "AGENT_OUTPUT_SCHEMA_INVALID") {
              return await normalizeNativeAgentOutputError(context.output, repairError)
            }
            latestFailure = {
              ...(repairedFailure ?? {
                error: repairError instanceof Error ? repairError : agentDiagnostics.AGENT_R0011({ message: String(repairError) }),
                text: repairResult?.text ?? latestFailure.text,
              }),
              evidence: latestFailure.evidence,
            }
          }
        }
        throw latestFailure.error
      }
    : undefined
  const setup = materialize && context.workspace && "materialize_sources" in toolSet
    ? () => reportWorkspaceMaterialization(toolSet, context.toolStepReporter)
    : undefined
  const prepared = plugins && steering && preparePluginCalls(plugins, commonSettings.prepareCall, toolSet, replacements =>
    preparedPluginTools(replacements, plugins, context.input.abortSignal, fallbackCapture?.collect), context.context, steering.prepareStep(undefined), { initialMessages, setup, pendingContext: plugins.pendingContext })
  if (!prepared) await setup?.()

  return {
    agent: new ToolLoopAgent({
      ...commonSettings,
      // SAFETY: The wrapper preserves all SDK settings and the tool signatures returned by prepareCall.
      ...(prepared ? { prepareCall: prepared.preparePluginCall as never } : {}),
      instructions,
      // SAFETY: Step logging wraps the resolved model with the SDK’s own language model middleware.
      model: agentModel as never,
      ...(nativeOutput ? { output: nativeOutput } : {}),
      experimental_repairToolCall: undefined,
      ...(steering && !plugins ? { prepareStep: steering.prepareStep(commonSettings.prepareStep) } : {}),
      // SAFETY: Repair selection above normalizes every supported repair callback to the AI SDK contract.
      repairToolCall: repairToolCall as never,
      // SAFETY: The merged SDK settings supply a stop condition or fall back to the SDK step counter.
      stopWhen: ((settings as Record<string, unknown>).stopWhen ?? isStepCount(stepLimit ?? 20)) as never,
      // SAFETY: Tool preparation converts schemas for the SDK and the budget and replay wrappers preserve each signature.
      ...(Object.keys(toolSet).length ? { tools: toolSet as never } : {}),
    }),
    // SAFETY: The resolved driver model and its middleware wrappers implement the AI SDK model contract.
    model: instrumentedModel as ToolLoopAgentSettings["model"],
    repairOutput, reviewedInput: prepared?.reviewedInput,
    auxiliaryCalls, trackCall,
    completeStep: prepared?.completeStep,
  }
}

export function createAiSdkAdapter(options: AiSdkAdapterOptions): AgentAdapter {
  const staticTools = typeof options.tools === "object" && options.tools
    ? prepareAgentTools(options.tools as AgentToolSet, { normalizeSchema: withAgentToolJsonSchema })
    : undefined
  return markMessageChannelInstructionConsumer({
    async generate(context) {
      const execution = options.execution
      const callInput = await getCallInput(context, execution?.attachments)
      const fallback = getFallbackOptions(execution?.workspaceFallback)
      const fallbackCapture = fallback.enabled || Boolean(context.output)
        ? createWorkspaceFallbackEvidenceCapture(fallback.enabled ? fallback.maxToolResults : 8)
        : undefined
      const turn = openAgentSteering(context)
      const { steering } = turn
      const { agent, model, repairOutput, reviewedInput, auxiliaryCalls, trackCall, completeStep } = await createAgent(options, context, fallbackCapture, turn, context.stepLog, "messages" in callInput ? callInput.messages : undefined, true).catch((error: unknown) => {
        steering?.close()
        throw error
      })
      const usageCapture = createUsageCapture(context.executionBudget)
      const repairUsageCaptures: Array<ReturnType<typeof createUsageCapture>> = []
      const fallbackUsageCapture = createUsageCapture(context.executionBudget)
      const repairCallInput = () => {
        const usageCapture = createUsageCapture(context.executionBudget)
        repairUsageCaptures.push(usageCapture)
        return {
          ...callInput,
          onEnd: usageCapture.onEnd,
          onLanguageModelCallEnd: usageCapture.onLanguageModelCallEnd,
          onStepEnd: usageCapture.onStepEnd,
        }
      }
      let approvalPending = false
      const generationCallbacks = (capture: ReturnType<typeof createUsageCapture>) => ({
        onEnd: capture.onEnd,
        onLanguageModelCallEnd: capture.onLanguageModelCallEnd,
        async onStepEnd(event: { response?: { messages?: ModelMessage[] } }) {
          completeStep?.(event.response?.messages)
          approvalPending ||= hasPendingToolApproval(event)
          await capture.onStepEnd(event)
          fallbackCapture?.collect(event)
        },
      })
      const originalCallInput = { ...callInput, ...generationCallbacks(usageCapture) }
      let generated: GenerateTextResult<ToolSet, never, never>
      let originalGenerated: GenerateTextResult<ToolSet, never, never> | undefined
      let repaired = false
      const synthesizedOutput = async (synthesized: { result: unknown, text: string }, original?: unknown, repairResult?: unknown) => {
        const captures = [usageCapture, ...auxiliaryCalls.map(call => call.capture), ...repairUsageCaptures, fallbackUsageCapture]
        let usageRecord: AgentUsageRecord | undefined
        if (fallbackUsageCapture.captured) {
          const calls = [
            { capture: usageCapture, result: originalGenerated ?? original },
            ...auxiliaryCalls,
            { capture: fallbackUsageCapture, result: synthesized.result },
            ...repairUsageCaptures.map((capture, index) => ({
              capture,
              ...(index === repairUsageCaptures.length - 1 ? { result: repairResult } : {}),
            })),
          ]
          usageRecord = await combinedUsageRecord(calls, combinedCapturedUsage(captures))
        }
        const raw = withCapturedUsage(original, captures)
        if (raw && typeof raw === "object" && usageRecord) {
          Object.defineProperty(raw, "usageRecord", {
            configurable: true,
            enumerable: true,
            value: usageRecord,
          })
        }
        const output = { raw, text: synthesized.text }
        if (usageRecord) {
          Object.defineProperty(output, "usageRecord", {
            configurable: true,
            enumerable: true,
            value: usageRecord,
          })
        }
        Object.defineProperty(output, synthesizedAgentOutputSymbol, { value: true })
        return output
      }
      const validatedSynthesizedOutput = async (synthesized: { result: unknown, text: string }, original?: unknown) => {
        if (!repairOutput || !context.output) return await synthesizedOutput(synthesized, original)
        try {
          await validateAgentOutput(context.output, synthesized.result)
          return await synthesizedOutput(synthesized, original)
        }
        catch (error) {
          const repairResult = await repairOutput({
            error: error instanceof Error ? error : agentDiagnostics.AGENT_R0012({ message: String(error) }),
            evidence: fallbackCapture?.evidence(),
            text: synthesized.text,
          }, repairCallInput) as GenerateTextResult<ToolSet, never, never>
          return await synthesizedOutput({ ...synthesized, text: repairResult.text }, original, repairResult)
        }
      }
      try {
        // SAFETY: each input is the call input that AI SDK built for this agent, and generate() resolves to the result of that call.
        const generate = async (input: Record<string, unknown>) => await agent.generate(input as never) as GenerateTextResult<ToolSet, never, never>
        generated = await generate(originalCallInput)
        originalGenerated = generated
        if (turn.plugins && reviewedInput) generated = await continueAfterStop(turn.plugins, originalCallInput, reviewedInput, generated, async (input) => {
          fallbackCapture?.startContinuation()
          const capture = createUsageCapture(context.executionBudget)
          const call = trackCall(capture)
          const result = await generate({ ...input, ...generationCallbacks(capture) })
          call.result = result
          return result
        })
      }
      catch (error) {
        if (approvalPending) return await normalizeNativeAgentOutputError(context.output, error)
        const failure = await nativeAgentOutputValidationFailure(context.output, error)
        const synthesized = failure && fallback.enabled && !failure.text.trim()
          ? await synthesizeWorkspaceFallbackFromEvidence(model, context, fallbackCapture?.evidence() ?? [], fallbackUsageCapture, turn.plugins?.fallbackPrompt)
          : undefined
        if (synthesized) return await validatedSynthesizedOutput(synthesized)
        const repairedOutput = failure && repairOutput
          ? await repairOutput({ ...failure, evidence: fallbackCapture?.evidence() }, repairCallInput) as GenerateTextResult<ToolSet, never, never>
          : undefined
        generated = repairedOutput ?? await normalizeNativeAgentOutputError(context.output, error)
        repaired = Boolean(repairedOutput)
      }
      finally {
        steering?.close()
      }
      if (!repaired && fallback.enabled && !hasPendingToolApproval(generated) && (generated.finishReason === "tool-calls" || !generated.text.trim() && hasToolResults(generated))) {
        const evidence = generated === originalGenerated ? collectToolResults(generated, fallback.maxToolResults) : []
        const synthesized = await synthesizeWorkspaceFallbackFromEvidence(model, context, evidence.length ? evidence : fallbackCapture?.evidence() ?? [], fallbackUsageCapture, turn.plugins?.fallbackPrompt)
        if (synthesized) return await validatedSynthesizedOutput(synthesized, generated)
      }
      if (!repaired && repairOutput && context.output) {
        try {
          await validateAgentOutput(context.output, generated)
        }
        catch (error) {
          // SAFETY: repairOutput returns the validated result of repairAgent.generate without changing its AI SDK result shape.
          generated = await repairOutput({
            error: error instanceof Error ? error : agentDiagnostics.AGENT_R0013({ message: String(error) }),
            evidence: fallbackCapture?.evidence(),
            text: generated.text,
          }, repairCallInput) as GenerateTextResult<ToolSet, never, never>
        }
      }
      if (fallbackUsageCapture.captured) trackCall(fallbackUsageCapture)
      const auxiliaryUsageCaptures = [...auxiliaryCalls.map(call => call.capture), ...repairUsageCaptures]
      const usageRecord = auxiliaryUsageCaptures.some(capture => capture.captured)
        ? await combinedUsageRecord([
            { capture: usageCapture, result: originalGenerated },
            ...auxiliaryCalls,
            ...repairUsageCaptures.map((capture, index) => ({
              capture,
              ...(index === repairUsageCaptures.length - 1 ? { result: generated } : {}),
            })),
          ], combinedCapturedUsage([usageCapture, ...auxiliaryUsageCaptures]))
        : undefined
      const result = withResolvedModelMetadata(withCapturedUsage(generated, [usageCapture, ...auxiliaryUsageCaptures]), model) as GenerateTextResult<ToolSet, never, never>
      if (usageRecord) {
        Object.defineProperty(result, "usageRecord", {
          configurable: true,
          enumerable: true,
          value: usageRecord,
        })
      }
      return result
    },
    async metadata(context) {
      const instructions = await resolveInstructions(options, context)
      const tools = options.tools ? await resolveValue(options.tools as never, context) : undefined
      const metadataTools = tools as AgentToolSet | undefined
      return {
        instructions: instructions ? [instructions] : [],
        tools: Object.entries(metadataTools || {}).map(([name, tool]) => ({
          category: "workspace",
          description: tool.description,
          icon: tool.icon ?? (name === "shell" ? "i-lucide-terminal" : "i-lucide-wrench"),
          name,
          status: "available" as const,
        })),
      }
    },
    name: "ai-sdk",
    ...(staticTools ? { tools: staticTools } : {}),
    async stream(context) {
      const usageCapture = createUsageCapture(context.executionBudget)
      const execution = options.execution
      const fallback = getFallbackOptions(execution?.workspaceFallback)
      const fallbackCapture = fallback.enabled
        ? createWorkspaceFallbackEvidenceCapture(fallback.maxToolResults)
        : undefined
      const callInput = await getCallInput(context, execution?.attachments)
      const turn = openAgentSteering(context)
      const { steering } = turn
      const { agent, model, completeStep } = await createAgent(options, context, fallbackCapture, turn, context.stepLog, "messages" in callInput ? callInput.messages : undefined).catch((error: unknown) => {
        steering?.close()
        throw error
      })
      const captureStep = async (event: { response?: { messages?: ModelMessage[] } }) => {
        completeStep?.(event.response?.messages)
        await usageCapture.onStepEnd(event)
        fallbackCapture?.collect(event)
      }
      const streamed = await agent.stream({
        ...callInput,
        onEnd: usageCapture.onEnd,
        onLanguageModelCallEnd: usageCapture.onLanguageModelCallEnd,
        onStepEnd: captureStep,
      } as never).then(undefined, (error: unknown) => {
        steering?.close()
        throw error
      }) as StreamTextResult<ToolSet, never, never>
      if (steering) void Promise.resolve(streamed.finishReason).then(steering.close, steering.close)
      const result = withResolvedModelMetadata(withCapturedUsage(streamed, usageCapture), model) as StreamTextResult<ToolSet, never, never>
      return withWorkspaceFallbackStreamResult(result, model, context, fallback, fallbackCapture?.evidence, turn.plugins?.fallbackPrompt)
    },
  })
}
