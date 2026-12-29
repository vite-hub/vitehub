import { fromBase64 } from "./internal/base64.ts"
import { isRuntimeRecord, isUnbrandedValue } from "./internal/runtime-type.ts"
import type { AgentUsageRecord } from "./types.ts"
import { messageDiagnostics } from "./message-diagnostics.ts"

export type MessageRole = "assistant" | "system" | "tool" | "user"

export interface MessageMetadata {
  [key: string]: unknown
}

export interface TextPart {
  id?: string
  text: string
  type: "text"
}

export interface DataPart {
  data: unknown
  id?: string
  type: "data" | `data-${string}`
}

declare global {
  interface ViteHubAgentChatDataTypes {
    "progress-summary": { id?: string, revision: number, summary: string, type: "progress-summary" }
    title: { title: string, type: "title" }
  }
}

export interface AgentChatData {
  entries: () => Array<[string, unknown]>
  get<TKey extends keyof ViteHubAgentChatDataTypes & string>(type: TKey): ViteHubAgentChatDataTypes[TKey] | undefined
  get<TKey extends keyof ViteHubAgentChatDataTypes & string, TField extends keyof NonNullable<ViteHubAgentChatDataTypes[TKey]> & string>(
    type: TKey,
    key: TField,
  ): NonNullable<ViteHubAgentChatDataTypes[TKey]>[TField] | undefined
  get(type: string): unknown
  get(type: string, key: string): unknown
  toJSON: () => Record<string, unknown>
}

export type AttachmentData = ArrayBuffer | Blob | string | Uint8Array
export type AudioData = AttachmentData

const blobSizeGetter = /* @__PURE__ */ (() => typeof globalThis.Blob === "function" ? Object.getOwnPropertyDescriptor(globalThis.Blob.prototype, "size")?.get : undefined)()
const arrayBufferByteLengthGetter = /* @__PURE__ */ (() => Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")?.get)()
const typedArrayTagGetter = /* @__PURE__ */ (() => Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)?.get)()
const typedArrayByteLengthGetter = /* @__PURE__ */ (() => Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), "byteLength")?.get)()

/** Brand checks that work for values created in another JavaScript realm. */
export function isBlobValue(value: unknown): value is Blob {
  if (!blobSizeGetter || isUnbrandedValue(value) || ArrayBuffer.isView(value)) return false
  try {
    if (Array.isArray(value)) return false
    Reflect.apply(blobSizeGetter, value, [])
    return true
  } catch {
    return false
  }
}

export function isArrayBufferValue(value: unknown): value is ArrayBuffer {
  if (!arrayBufferByteLengthGetter || isUnbrandedValue(value) || ArrayBuffer.isView(value)) return false
  try {
    if (Array.isArray(value)) return false
    if (typeof globalThis.Blob === "function" && value instanceof globalThis.Blob) return false
    Reflect.apply(arrayBufferByteLengthGetter, value, [])
    return true
  } catch {
    return false
  }
}

export function arrayBufferByteLength(value: ArrayBuffer): number {
  // SAFETY: The intrinsic ArrayBuffer byteLength getter reads the internal slot.
  return Reflect.apply(arrayBufferByteLengthGetter!, value, []) as number
}

export function isUint8ArrayValue(value: unknown): value is Uint8Array {
  if (!typedArrayTagGetter || !typedArrayByteLengthGetter || !ArrayBuffer.isView(value)) return false
  try {
    return Reflect.apply(typedArrayTagGetter, value, []) === "Uint8Array"
      && Reflect.apply(typedArrayByteLengthGetter, value, []) >= 0
  } catch {
    return false
  }
}

export function uint8ArrayByteLength(value: Uint8Array): number {
  // SAFETY: The intrinsic TypedArray byteLength getter reads the internal slot.
  return Reflect.apply(typedArrayByteLengthGetter!, value, []) as number
}

export interface AttachmentPart {
  data?: AttachmentData
  fetchData?: () => Promise<AttachmentData> | AttachmentData
  fetchMetadata?: Record<string, string>
  id?: string
  mediaType: string
  name?: string
  size?: number
  type: "audio" | "file" | "image"
  url?: string
}

export interface AudioPart extends AttachmentPart {
  type: "audio"
}

export interface FilePart extends AttachmentPart {
  type: "file"
}

export interface ImagePart extends AttachmentPart {
  type: "image"
}

export type ToolInvocationState = "approval-required" | "failed" | "proposed" | "running" | "completed"

export interface ToolInvocation {
  error?: string
  id: string
  input?: unknown
  name: string
  output?: unknown
  state: ToolInvocationState
}

export interface ToolCallPart {
  id: string
  input?: unknown
  name: string
  state: Exclude<ToolInvocationState, "completed">
  type: "tool-call"
}

export interface ToolResultPart {
  error?: string
  id: string
  name: string
  output?: unknown
  state: "completed" | "failed"
  type: "tool-result"
}

export interface ApprovalRequestPart {
  id: string
  input?: unknown
  name: string
  reason?: string
  toolCallId?: string
  type: "approval-request"
}

export interface ApprovalDecisionPart {
  approved: boolean
  decidedAt?: string
  id: string
  reason?: string
  type: "approval-decision"
}

export interface SourcePart {
  id?: string
  sourceType?: string
  title?: string
  type: "source"
  url?: string
}

export interface ErrorPart {
  error: string
  id?: string
  recoverable?: boolean
  type: "error"
}

export type MessagePart =
  | ApprovalDecisionPart
  | ApprovalRequestPart
  | AudioPart
  | DataPart
  | ErrorPart
  | FilePart
  | ImagePart
  | SourcePart
  | TextPart
  | ToolCallPart
  | ToolResultPart

export const isAttachmentBlob: (value: unknown) => value is Blob = isBlobValue

export function isAttachmentData(value: unknown): value is AttachmentData {
  if (typeof value === "string") return value.length > 0
  if (isUnbrandedValue(value)) return false
  if (ArrayBuffer.isView(value)) return isUint8ArrayValue(value) && uint8ArrayByteLength(value) > 0
  if (isArrayBufferValue(value)) return arrayBufferByteLength(value) > 0
  return isAttachmentBlob(value)
}

export function isAttachmentPart(value: unknown): value is AttachmentPart {
  if (!value || typeof value !== "object") return false
  // SAFETY: Message parsing establishes the asserted serialized message contract.
  const type = (value as { type?: unknown }).type
  return type === "audio" || type === "file" || type === "image"
}

export function currentInputAttachments(messages: Message[], messageId?: string): AttachmentPart[] {
  const current = messageId
    ? messages.find(message => message.id === messageId)
    : messages.findLast(message => message.role === "user")
  return current?.parts.filter(isAttachmentPart) ?? []
}

export function resolveAttachmentData(part: AttachmentPart): Promise<AttachmentData | undefined> {
  if (typeof part.fetchData !== "function") return Promise.resolve(isAttachmentData(part.data) ? part.data : undefined)
  return Promise.resolve().then(() => part.fetchData!()).then(data => isAttachmentData(data) ? data : undefined)
}

export function memoizeMessageAttachmentData(messages: Message[]): Message[] {
  let changed = false
  const memoized = messages.map((message) => {
    let messageChanged = false
    const parts = message.parts.map((part) => {
      if (!isAttachmentPart(part) || typeof part.fetchData !== "function") return part
      changed = true
      messageChanged = true
      const fetchData = part.fetchData
      let resolution: Promise<AttachmentData> | undefined
      return {
        ...part,
        fetchData: () => resolution ??= Promise.resolve().then(() => fetchData.call(part)),
      }
    })
    return messageChanged ? { ...message, parts } : message
  })
  return changed ? memoized : messages
}

export async function materializeMessageAttachmentData(messages: Message[], optionalImage?: (message: Message) => boolean): Promise<Message[]> {
  let changed = false
  const materialized = await Promise.all(messages.map(async (message) => {
    let messageChanged = false
    const parts = await Promise.all(message.parts.map(async (part) => {
      if (!isAttachmentPart(part)) return part
      const hasFetchData = typeof part.fetchData === "function"
      const hasData = isAttachmentData(part.data)
      const hasProviderLocator = part.fetchMetadata !== undefined || part.url !== undefined
      if (!hasFetchData && !hasData && !hasProviderLocator) return part
      changed = true
      messageChanged = true
      const { fetchData: _fetchData, fetchMetadata: _fetchMetadata, url: _url, ...resolved } = part
      if (!hasFetchData && !hasData) return resolved
      try {
        const data = await resolveAttachmentData(part)
        if (hasFetchData && data === undefined) {
          throw messageDiagnostics.AGENT_R0646({ message: `[vitehub] ${part.type} attachment fetchData() did not return supported attachment data.` })
        }
        return { ...resolved, data }
      } catch (error) {
        if (part.type === "image" && optionalImage?.(message)) return undefined
        throw error
      }
    }))
    return messageChanged ? { ...message, parts: parts.filter(part => part !== undefined) } : message
  }))
  return changed ? materialized : messages
}

export function attachmentStringBytes(value: string, mediaType: string): Uint8Array {
  const dataUrl = /^data:([^,]*?),(.*)$/is.exec(value)
  if (dataUrl) {
    const encoded = dataUrl[2]!
    if (dataUrl[1]!.split(";").some(parameter => parameter.toLowerCase() === "base64")) {
      return base64Bytes(encoded)
    }
    const bytes = new TextEncoder().encode(encoded)
    let readIndex = 0
    let writeIndex = 0
    while (readIndex < bytes.length) {
      if (bytes[readIndex] === 37) {
        const encodedByte = String.fromCharCode(bytes[readIndex + 1]!, bytes[readIndex + 2]!)
        if (!/^[\da-f]{2}$/i.test(encodedByte)) throw new URIError("URI malformed")
        bytes[writeIndex++] = Number.parseInt(encodedByte, 16)
        readIndex += 3
      }
      else {
        bytes[writeIndex++] = bytes[readIndex++]!
      }
    }
    return bytes.slice(0, writeIndex)
  }
  if (isTextAttachmentMediaType(mediaType)) {
    return new TextEncoder().encode(value)
  }
  return base64Bytes(value)
}

export function attachmentStringByteLength(value: string, mediaType: string): number {
  const dataUrl = /^data:([^,]*?),(.*)$/is.exec(value)
  const encoded = dataUrl?.[2] ?? value
  const base64 = dataUrl ? dataUrl[1]!.split(";").some(parameter => parameter.toLowerCase() === "base64") : !isTextAttachmentMediaType(mediaType)
  if (base64) return base64ByteLength(encoded)
  if (!dataUrl && !/[\u0080-\uFFFF]/.test(encoded)) return encoded.length
  let byteLength = 0
  for (let index = 0; index < encoded.length;) {
    if (dataUrl && encoded.charCodeAt(index) === 37) {
      const encodedByte = encoded.slice(index + 1, index + 3)
      if (!/^[\da-f]{2}$/i.test(encodedByte)) throw new URIError("URI malformed")
      byteLength++
      index += 3
      continue
    }
    const codePoint = encoded.codePointAt(index)!
    byteLength += codePoint <= 0x7F ? 1 : codePoint <= 0x7FF ? 2 : codePoint <= 0xFFFF ? 3 : 4
    index += codePoint > 0xFFFF ? 2 : 1
  }
  return byteLength
}

function base64ByteLength(value: string): number {
  if (!/[\s\uD800-\uDBFF]/.test(value)) {
    const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0
    return Math.floor(value.length * 3 / 4) - padding
  }
  let normalizedLength = 0
  let previous = ""
  let last = ""
  for (const character of value) {
    if (/\s/.test(character)) continue
    normalizedLength++
    previous = last
    last = character
  }
  const padding = last === "=" ? previous === "=" ? 2 : 1 : 0
  return Math.floor(normalizedLength * 3 / 4) - padding
}

function base64Bytes(value: string): Uint8Array {
  const normalized = value.replaceAll(/\s/g, "").replaceAll("-", "+").replaceAll("_", "/")
  const padded = normalized.padEnd(normalized.length + (4 - normalized.length % 4) % 4, "=")
  return fromBase64(padded)
}

export function isTextAttachmentMediaType(mediaType: string): boolean {
  const normalized = mediaType.split(";", 1)[0]!.trim().toLowerCase()
  return normalized.startsWith("text/") || normalized === "application/json" || normalized === "application/xml" || normalized.endsWith("+json") || normalized.endsWith("+xml")
}

export interface Message {
  createdAt?: string
  id: string
  metadata?: MessageMetadata
  parts: MessagePart[]
  role: MessageRole
}

export type AgentMessagePhase = "commentary" | "final"

export type AgentActivity =
  | { kind: "action", name: string }
  | { kind: "tool" }

export type StreamEvent =
  | { id?: string, messageId?: string, phase?: AgentMessagePhase, role?: MessageRole, text: string, type: "text-delta" }
  /** Reasoning summary text from a provider Driver, such as a Codex title "**Inspecting the config**". It is never answer text. */
  | { id?: string, messageId?: string, text: string, type: "reasoning-delta" }
  | { data: unknown, id?: string, messageId?: string, transient?: boolean, type: "data" | `data-${string}` }
  | { activity?: AgentActivity, id: string, input?: unknown, messageId?: string, name: string, title?: string, type: "tool-call" | "tool-input-start" }
  | { activity?: AgentActivity, durationMs?: number, error?: string, id: string, messageId?: string, name: string, output?: unknown, title?: string, type: "tool-result" }
  | { id: string, input?: unknown, messageId?: string, name: string, reason?: string, toolCallId?: string, type: "approval-request" }
  | { approved: boolean, decidedAt?: Date | string, id: string, messageId?: string, reason?: string, type: "approval-decision" }
  | { code?: "AGENT_MODEL_GATEWAY_UNAUTHENTICATED", error: string, id?: string, messageId?: string, recoverable?: boolean, type: "error" }
  | { messageId?: string, usageRecord: AgentUsageRecord, type: "usage" }
  | { messageId?: string, reason?: string, type: "finish" }

export type RunEvent = StreamEvent

export interface CreateMessageOptions {
  createdAt?: Date | string
  id?: string
  metadata?: MessageMetadata
  parts?: Array<MessagePart | string>
  role: MessageRole
  text?: string
}

export interface SerializedMessages {
  messages: Message[]
  version: 1
}

function createId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`
}

function isDateValue(value: unknown): value is Date {
  if (isUnbrandedValue(value) || ArrayBuffer.isView(value)) return false
  try {
    if (Array.isArray(value)) return false
    Date.prototype.getTime.call(value)
    return true
  }
  catch {
    return false
  }
}

function normalizeCreatedAt(value: Date | string | undefined): string | undefined {
  if (value === undefined) return undefined
  if (isDateValue(value)) return Date.prototype.toISOString.call(value)
  if (typeof value !== "string") {
    throw messageDiagnostics.AGENT_R0651({ message: "[vitehub:messages] message.createdAt must be serialized before storing." })
  }
  return value
}

function normalizePart(part: MessagePart | string, index: number): MessagePart {
  if (typeof part === "string") {
    return { id: `text-${index}`, text: part, type: "text" }
  }
  return part
}

export function createMessage<Role extends Message["role"]>(options: CreateMessageOptions & { role: Role }): Message & { role: Role } {
  const parts = [
    ...(options.text ? [{ id: "text-0", text: options.text, type: "text" } satisfies TextPart] : []),
    ...(options.parts || []).map(normalizePart),
  ]

  const message: Message & { role: Role } = {
    id: options.id || createId("msg"),
    parts,
    role: options.role,
  }
  const createdAt = normalizeCreatedAt(options.createdAt)
  if (createdAt) message.createdAt = createdAt
  if (options.metadata) message.metadata = options.metadata
  validateMessage(message)
  return message
}

export function getMessageText(message: Message): string {
  return message.parts
    .filter((part): part is TextPart => part.type === "text")
    .map(part => part.text)
    .join("")
}

export function appendMessageText(message: Message, text: string): Message {
  if (!text) return message
  return {
    ...message,
    parts: [
      ...message.parts,
      {
        id: `text-${message.parts.length}`,
        text,
        type: "text",
      },
    ],
  }
}

export function getToolInvocations(message: Message): ToolInvocation[] {
  const invocations = new Map<string, ToolInvocation>()
  const approvalRequests = new Map(message.parts.flatMap(part => part.type === "approval-request"
    ? [[part.toolCallId ?? part.id, part] as const]
    : []))

  for (const part of message.parts) {
    if (part.type === "approval-request") {
      const id = part.toolCallId ?? part.id
      const invocation = invocations.get(id)
      invocations.set(id, {
        id,
        input: part.input,
        name: part.name,
        ...invocation,
        state: "approval-required",
      })
    }
    if (part.type === "tool-call") {
      const approval = approvalRequests.get(part.id)
      invocations.set(part.id, {
        id: part.id,
        input: part.input,
        name: part.name,
        state: approval ? "approval-required" : part.state,
      })
    }
    if (part.type === "tool-result") {
      invocations.set(part.id, {
        error: part.error,
        id: part.id,
        name: part.name,
        output: part.output,
        state: part.state,
      })
    }
  }

  return [...invocations.values()]
}

function assertString(value: unknown, field: string): void {
  if (typeof value !== "string" || !value) {
    throw messageDiagnostics.AGENT_R0647({ message: `[vitehub:messages] ${field} must be a non-empty string.` })
  }
}

function assertSerializable(value: unknown, field: string): void {
  if (value === undefined) {
    throw messageDiagnostics.AGENT_R0648({ message: `[vitehub:messages] ${field} must not be undefined.` })
  }
  if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") {
    throw messageDiagnostics.AGENT_R0649({ message: `[vitehub:messages] ${field} must be JSON serializable.` })
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw messageDiagnostics.AGENT_R0650({ message: `[vitehub:messages] ${field} must be a finite number.` })
  }
  if (!value || typeof value !== "object") {
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertSerializable(item, `${field}[${index}]`))
    return
  }
  if (isDateValue(value)) {
    throw messageDiagnostics.AGENT_R0651({ message: `[vitehub:messages] ${field} must be serialized before storing.` })
  }
  for (const [key, item] of Object.entries(value)) {
    assertSerializable(item, `${field}.${key}`)
  }
}

export function validateMessage(message: Message): void {
  assertString(message.id, "message.id")
  assertSerializable(message.id, "message.id")
  if (message.createdAt !== undefined) {
    if (typeof message.createdAt !== "string") {
      throw messageDiagnostics.AGENT_R0651({ message: "[vitehub:messages] message.createdAt must be serialized before storing." })
    }
    assertSerializable(message.createdAt, "message.createdAt")
  }
  if (message.metadata !== undefined) assertSerializable(message.metadata, "message.metadata")
  if (!["assistant", "system", "tool", "user"].includes(message.role)) {
    throw messageDiagnostics.AGENT_R0652({ message: `[vitehub:messages] Unsupported message role: ${String(message.role)}.` })
  }
  if (!Array.isArray(message.parts)) {
    throw messageDiagnostics.AGENT_R0653({ message: "[vitehub:messages] message.parts must be an array." })
  }

  const first = message.parts[0]
  if (message.parts.length === 1 && first?.type === "text" && typeof first.text === "string") {
    assertSerializable(first, "message.parts[0]")
    return
  }

  const openToolCalls = new Map<string, ToolCallPart | ApprovalRequestPart>()
  for (const [index, part] of message.parts.entries()) {
    if (!isAttachmentPart(part)) {
      assertSerializable(part, `message.parts[${index}]`)
    }
    switch (part.type) {
      case "text":
        if (typeof part.text !== "string") throw messageDiagnostics.AGENT_R0654({ message: "[vitehub:messages] text part requires text." })
        break
      case "tool-call":
        assertString(part.id, "tool-call.id")
        assertString(part.name, "tool-call.name")
        openToolCalls.set(part.id, part)
        break
      case "approval-request":
        assertString(part.id, "approval-request.id")
        assertString(part.name, "approval-request.name")
        if (part.toolCallId !== undefined) assertString(part.toolCallId, "approval-request.toolCallId")
        openToolCalls.set(part.id, part)
        break
      case "approval-decision":
        assertString(part.id, "approval-decision.id")
        if (typeof part.approved !== "boolean") throw messageDiagnostics.AGENT_R0655({ message: "[vitehub:messages] approval-decision.approved must be a boolean." })
        if (!openToolCalls.has(part.id)) {
          throw messageDiagnostics.AGENT_R0656({ message: `[vitehub:messages] approval-decision "${part.id}" must follow a matching approval-request.` })
        }
        break
      case "tool-result":
        assertString(part.id, "tool-result.id")
        assertString(part.name, "tool-result.name")
        if (!openToolCalls.has(part.id)) {
          throw messageDiagnostics.AGENT_R0657({ message: `[vitehub:messages] tool-result "${part.id}" must follow a matching tool-call or approval-request.` })
        }
        openToolCalls.delete(part.id)
        break
      case "data":
        if (!("data" in part)) throw messageDiagnostics.AGENT_R0658({ message: "[vitehub:messages] data part requires data." })
        break
      case "audio":
      case "file":
      case "image": {
        const { fetchData: _fetchData, ...serializablePart } = part
        assertSerializable(serializablePart, `message.parts[${index}]`)
        if (typeof part.mediaType !== "string" || !part.mediaType) {
          throw messageDiagnostics.AGENT_R0659({ message: `[vitehub:messages] ${part.type} part requires a mediaType.` })
        }
        if (part.type === "audio" && !part.mediaType.startsWith("audio/")) {
          throw messageDiagnostics.AGENT_R0660({ message: "[vitehub:messages] audio part requires an audio/* mediaType." })
        }
        if (part.type === "image" && !part.mediaType.startsWith("image/")) {
          throw messageDiagnostics.AGENT_R0661({ message: "[vitehub:messages] image part requires an image/* mediaType." })
        }
        const hasData = isAttachmentData(part.data)
        const hasFetchData = typeof part.fetchData === "function"
        const hasUrl = typeof part.url === "string" && part.url.length > 0
        if (!hasData && !hasFetchData && !hasUrl) {
          throw messageDiagnostics.AGENT_R0662({ message: `[vitehub:messages] ${part.type} part requires data, fetchData, or url.` })
        }
        if (part.id !== undefined) assertString(part.id, `${part.type}.id`)
        break
      }
      case "source":
      case "error":
        break
      default:
        if (typeof part.type === "string" && part.type.startsWith("data-")) {
          if (!("data" in part)) throw messageDiagnostics.AGENT_R0663({ message: "[vitehub:messages] data part requires data." })
          break
        }
        throw messageDiagnostics.AGENT_R0664({ message: `[vitehub:messages] Unsupported message part type: ${String((part as { type?: unknown }).type)}.` })
    }
  }
}

function hasOpenToolOrApprovalRequest(parts: readonly MessagePart[], id: string): boolean {
  for (let index = parts.length - 1; index >= 0; index--) {
    const part = parts[index]!
    if (part.type === "tool-result" && part.id === id) return false
    if ((part.type === "tool-call" || part.type === "approval-request") && part.id === id) return true
  }
  return false
}

export function applyStreamEvent(messages: Message[], event: StreamEvent): Message[] {
  const next = messages.slice()
  if (event.type === "finish" || event.type === "usage" || event.type === "reasoning-delta") {
    return next
  }
  if ("data" in event && event.transient) {
    return next
  }

  const fallback = next.at(-1)
  const id = event.messageId || (fallback?.role === "assistant" ? fallback.id : createId("msg"))
  const targetIndex = fallback?.id === id ? next.length - 1 : next.findIndex(item => item.id === id)
  const isNew = targetIndex === -1
  let message: Message
  if (isNew) {
    message = createMessage({ id, parts: [], role: "assistant" })
    next.push(message)
  }
  else {
    const existing = next[targetIndex]!
    message = { ...existing, parts: existing.parts.slice() }
    next[targetIndex] = message
  }

  if ("role" in event && event.role) {
    message.role = event.role
    if (!isNew && !["assistant", "system", "tool", "user"].includes(message.role)) {
      throw messageDiagnostics.AGENT_R0652({ message: `[vitehub:messages] Unsupported message role: ${String(message.role)}.` })
    }
  }

  if (event.type === "text-delta") {
    if (typeof event.text !== "string") throw messageDiagnostics.AGENT_R0654({ message: "[vitehub:messages] text part requires text." })
    const last = message.parts.at(-1)
    if (last?.type === "text" && (!event.id || last.id === event.id)) {
      if (!isNew && typeof last.text !== "string") throw messageDiagnostics.AGENT_R0654({ message: "[vitehub:messages] text part requires text." })
      message.parts[message.parts.length - 1] = { ...last, text: last.text + event.text }
    }
    else {
      const part: TextPart = { ...(event.id !== undefined ? { id: event.id } : {}), text: event.text, type: "text" }
      if (!isNew) assertSerializable(part, `message.parts[${message.parts.length}]`)
      message.parts.push(part)
    }
  }
  else if ("data" in event && (event.type === "data" || event.type.startsWith("data-"))) {
    const part: DataPart = { ...(event.id !== undefined ? { id: event.id } : {}), data: event.data, type: event.type }
    if (!isNew) assertSerializable(part, `message.parts[${message.parts.length}]`)
    message.parts.push(part)
  }
  else if (event.type === "tool-input-start") {
    const part: ToolCallPart = { id: event.id, ...(event.input !== undefined ? { input: event.input } : {}), name: event.name, state: "running", type: "tool-call" }
    if (!isNew) {
      assertSerializable(part, `message.parts[${message.parts.length}]`)
      assertString(part.id, "tool-call.id")
      assertString(part.name, "tool-call.name")
    }
    message.parts.push(part)
  }
  else if (event.type === "tool-call") {
    const existingIndex = message.parts.findIndex(part => part.type === "tool-call" && part.id === event.id)
    const existingPart = existingIndex !== -1 ? message.parts[existingIndex] : undefined
    if (existingPart?.type === "tool-call") {
      if (event.input !== undefined) {
        const updated: ToolCallPart = { ...existingPart, input: event.input }
        if (!isNew) {
          assertSerializable(updated, `message.parts[${existingIndex}]`)
          assertString(updated.id, "tool-call.id")
          assertString(updated.name, "tool-call.name")
        }
        message.parts[existingIndex] = updated
      }
    }
    else {
      const part: ToolCallPart = { id: event.id, ...(event.input !== undefined ? { input: event.input } : {}), name: event.name, state: "proposed", type: "tool-call" }
      if (!isNew) {
        assertSerializable(part, `message.parts[${message.parts.length}]`)
        assertString(part.id, "tool-call.id")
        assertString(part.name, "tool-call.name")
      }
      message.parts.push(part)
    }
  }
  else if (event.type === "tool-result") {
    const part: ToolResultPart = {
      ...(event.error !== undefined ? { error: event.error } : {}),
      id: event.id,
      name: event.name,
      ...(event.output !== undefined ? { output: event.output } : {}),
      state: event.error ? "failed" : "completed",
      type: "tool-result",
    }
    if (!isNew) {
      assertSerializable(part, `message.parts[${message.parts.length}]`)
      assertString(part.id, "tool-result.id")
      assertString(part.name, "tool-result.name")
      if (!hasOpenToolOrApprovalRequest(message.parts, part.id)) {
        throw messageDiagnostics.AGENT_R0657({ message: `[vitehub:messages] tool-result "${part.id}" must follow a matching tool-call or approval-request.` })
      }
    }
    message.parts.push(part)
  }
  else if (event.type === "approval-request") {
    const part: ApprovalRequestPart = {
      id: event.id,
      ...(event.input !== undefined ? { input: event.input } : {}),
      name: event.name,
      ...(event.reason !== undefined ? { reason: event.reason } : {}),
      ...(event.toolCallId !== undefined ? { toolCallId: event.toolCallId } : {}),
      type: "approval-request",
    }
    if (!isNew) {
      assertSerializable(part, `message.parts[${message.parts.length}]`)
      assertString(part.id, "approval-request.id")
      assertString(part.name, "approval-request.name")
      if (part.toolCallId !== undefined) assertString(part.toolCallId, "approval-request.toolCallId")
    }
    message.parts.push(part)
  }
  else if (event.type === "approval-decision") {
    const decidedAt = normalizeCreatedAt(event.decidedAt)
    const part: ApprovalDecisionPart = {
      approved: event.approved,
      ...(decidedAt !== undefined ? { decidedAt } : {}),
      id: event.id,
      ...(event.reason !== undefined ? { reason: event.reason } : {}),
      type: "approval-decision",
    }
    if (!isNew) {
      assertSerializable(part, `message.parts[${message.parts.length}]`)
      assertString(part.id, "approval-decision.id")
      if (typeof part.approved !== "boolean") throw messageDiagnostics.AGENT_R0655({ message: "[vitehub:messages] approval-decision.approved must be a boolean." })
      if (!hasOpenToolOrApprovalRequest(message.parts, part.id)) {
        throw messageDiagnostics.AGENT_R0656({ message: `[vitehub:messages] approval-decision "${part.id}" must follow a matching approval-request.` })
      }
    }
    message.parts.push(part)
  }
  else if (event.type === "error") {
    const part: ErrorPart = {
      error: event.error,
      ...(event.id !== undefined ? { id: event.id } : {}),
      ...(event.recoverable !== undefined ? { recoverable: event.recoverable } : {}),
      type: "error",
    }
    if (!isNew) assertSerializable(part, `message.parts[${message.parts.length}]`)
    message.parts.push(part)
  }

  if (isNew) validateMessage(message)
  return next
}

export async function collectStreamEvents(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = []
  for await (const event of stream) {
    events.push(event)
  }
  return events
}

export function serializeMessages(messages: Message[]): string {
  for (const [messageIndex, message] of messages.entries()) {
    validateMessage(message)
    for (const [partIndex, part] of message.parts.entries()) {
      if (isAttachmentPart(part) && typeof part.fetchData === "function") {
        throw messageDiagnostics.AGENT_R0665({ message: `[vitehub:messages] serializeMessages() cannot serialize message[${messageIndex}].parts[${partIndex}].fetchData. Resolve or remove the attachment callback before serializing.` })
      }
      if (isAttachmentPart(part) && part.data !== undefined && typeof part.data !== "string") {
        throw messageDiagnostics.AGENT_R0666({ message: `[vitehub:messages] serializeMessages() cannot serialize binary data in message[${messageIndex}].parts[${partIndex}]. Resolve it to a string or URL before serializing.` })
      }
    }
  }
  return JSON.stringify({ messages, version: 1 } satisfies SerializedMessages)
}

function messageFromRecord(value: object): Message {
  // SAFETY: validateMessage checks every Message field and throws for any other shape.
  const message = value as Message
  validateMessage(message)
  return message
}

export function deserializeMessages(input: string | SerializedMessages): Message[] {
  const parsed: unknown = typeof input === "string" ? JSON.parse(input) : input
  if (!isRuntimeRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.messages)) {
    throw messageDiagnostics.AGENT_R0667({ message: "[vitehub:messages] Unsupported serialized messages payload." })
  }
  return parsed.messages.map((value) => {
    if (!isRuntimeRecord(value)) throw messageDiagnostics.AGENT_R0668({ message: "[vitehub:messages] Serialized messages must contain message records." })
    return messageFromRecord(value)
  })
}

export function createAgentChatData(
  parts: Iterable<{ data?: unknown, id?: unknown, transient?: unknown, type?: unknown }> = [],
): AgentChatData {
  const values = new Map<string, unknown>()
  for (const part of parts) {
    if (typeof part?.type === "string" && part.type.startsWith("data-") && part.type.length > 5) {
      const type = part.type.slice(5)
      if (part.data === null) values.delete(type)
      else values.set(type, part.data)
    }
  }
  return {
    entries: () => Array.from(values.entries()),
    get(type: string, key?: string): unknown {
      const value = values.get(type)
      if (key === undefined) return value
      return value && typeof value === "object"
        ? (value as Record<string, unknown>)[key]
        : undefined
    },
    toJSON: () => Object.fromEntries(values),
  }
}
