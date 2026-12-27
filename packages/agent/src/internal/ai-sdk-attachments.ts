import { isArrayBufferValue, isAttachmentBlob, isAttachmentData, isAttachmentPart, isUint8ArrayValue, resolveAttachmentData } from "../messages.ts"
import { agentDiagnostics } from "../runtime-diagnostics.ts"
import { isRuntimeRecord } from "./runtime-type.ts"

import type { AttachmentData, AttachmentPart, Message, MessagePart } from "../messages.ts"
import type { AgentAdapterRunContext, AgentAttachmentExecutionOptions } from "../types.ts"

const defaultAiSdkAttachmentMaxBytes = 25 * 1024 * 1024
const attachmentTextEncoder = new TextEncoder()
const attachmentResolutionConcurrency = 6

function aiSdkAttachmentMaxBytes(options: AgentAttachmentExecutionOptions | undefined): number {
  const maxBytes = options?.maxBytes ?? defaultAiSdkAttachmentMaxBytes
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw agentDiagnostics.AGENT_R0006({ message: "[vitehub] aiSdk({ execution: { attachments: { maxBytes } } }) must be a positive finite number." })
  }
  return maxBytes
}

export function attachmentDataByteLength(data: AttachmentData | undefined): number | undefined {
  if (isAttachmentBlob(data)) return data.size
  if (isArrayBufferValue(data)) return data.byteLength
  if (isUint8ArrayValue(data)) return data.byteLength
  if (typeof data === "string") return typeof Buffer === "function" ? Buffer.byteLength(data) : attachmentTextEncoder.encode(data).byteLength
}

export function resolvedImageMediaType(data: AttachmentData): string | undefined {
  if (isAttachmentBlob(data) && data.type.startsWith("image/")) return data.type
  if (typeof data === "string") {
    if (data.startsWith("data:") || data.startsWith("DATA:")) {
      const dataUrlMediaType = /^data:(image\/[^;,]+)[;,]/i.exec(data.slice(0, 128))?.[1]?.toLowerCase()
      if (dataUrlMediaType) return dataUrlMediaType
    }
    if (!data.length || data.length % 4 !== 0) return
    const prefix = data.slice(0, Math.min(data.length, 24))
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(prefix)) return
    if (data.length > 24 && !/^[A-Za-z0-9+/]{2,4}={0,2}$/.test(data.slice(-4))) return
    try {
      const decoded = atob(prefix)
      return resolvedImageMediaType(Uint8Array.from(decoded, character => character.charCodeAt(0)))
    }
    catch {
      return
    }
  }
  const bytes = isUint8ArrayValue(data)
    ? data
    : isArrayBufferValue(data) ? new Uint8Array(data, 0, Math.min(data.byteLength, 16)) : undefined
  if (!bytes) return
  const startsWith = (signature: number[], offset = 0) => signature.every((byte, index) => bytes[offset + index] === byte)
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
  const resolvedByteLength = attachmentDataByteLength(resolved)
  assertAttachmentWithinLimit(part, resolvedByteLength, maxBytes)
  const blobBuffer = isAttachmentBlob(resolved) ? await resolved.arrayBuffer() : undefined
  const data = blobBuffer ?? resolved
  const byteLength = blobBuffer ? blobBuffer.byteLength : (resolvedByteLength ?? 0)
  assertAttachmentWithinLimit(part, byteLength, maxBytes)
  const { fetchData: _fetchData, fetchMetadata: _fetchMetadata, url: _url, ...rest } = part
  const mediaType = part.type === "image"
    ? resolvedImageMediaType(resolved) ?? (data !== resolved ? resolvedImageMediaType(data) : undefined)
    : undefined
  return { byteLength, part: { ...rest, data, ...(mediaType ? { mediaType } : {}) } }
}

async function mapAttachmentConcurrent<T, R>(items: readonly T[], worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = Array.from<R>({ length: items.length })
  let next = 0
  await Promise.all(Array.from({ length: Math.min(attachmentResolutionConcurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await worker(items[index]!)
    }
  }))
  return results
}

export function channelCurrentMessageId(context: AgentAdapterRunContext): string | null | undefined {
  const inputContext = context.input.context
  if (!isRuntimeRecord(inputContext)) return
  const channel = isRuntimeRecord(inputContext.channel) ? inputContext.channel : undefined
  const message = isRuntimeRecord(channel?.message) ? channel.message : undefined
  return typeof message?.id === "string" && message.id ? message.id : null
}

export async function resolveModelAttachments(messages: Message[], options: AgentAttachmentExecutionOptions | undefined, currentMessageId?: string | null): Promise<Message[]> {
  const maxBytes = aiSdkAttachmentMaxBytes(options)
  let remainingBytes = maxBytes
  const currentMessageIndex = currentMessageId === null ? messages.findLastIndex(message => message.role === "user") : undefined
  const isHistorical = (message: Message, messageIndex: number) => currentMessageId !== undefined
    && (currentMessageId === null ? messageIndex !== currentMessageIndex : message.id !== currentMessageId)
  const currentParts: AttachmentPart[] = []
  const historyParts: AttachmentPart[] = []
  for (const [messageIndex, message] of messages.entries()) {
    if (message.role !== "user") continue
    const target = isHistorical(message, messageIndex) ? historyParts : currentParts
    for (const part of message.parts) if (isAttachmentPart(part)) target.push(part)
  }
  const resolvedParts = new Map<AttachmentPart, AttachmentPart | undefined>()
  const currentSettled = await mapAttachmentConcurrent(currentParts, async part => {
    try { return { ok: true as const, value: await resolveModelAttachmentPart(part, maxBytes) } }
    catch (error) { return { error, ok: false as const } }
  })
  for (let index = 0; index < currentParts.length; index++) {
    const part = currentParts[index]!
    const item = currentSettled[index]!
    assertAttachmentWithinLimit(part, part.size, remainingBytes)
    if (!item.ok) throw item.error
    assertAttachmentWithinLimit(part, item.value.byteLength, remainingBytes)
    remainingBytes -= item.value.byteLength
    resolvedParts.set(part, item.value.part)
  }
  if (remainingBytes > 0 && historyParts.length) {
    const historyBudget = remainingBytes
    const historyCandidates = historyParts.filter(part => (part.data || part.fetchData) && (typeof part.size !== "number" || part.size <= historyBudget))
    const historySettled = await mapAttachmentConcurrent(historyCandidates, async part => {
      try { return await resolveModelAttachmentPart(part, historyBudget) }
      catch { return undefined }
    })
    for (let index = 0; index < historyCandidates.length; index++) {
      if (remainingBytes <= 0) break
      const resolved = historySettled[index]
      if (!resolved || resolved.byteLength > remainingBytes) continue
      remainingBytes -= resolved.byteLength
      resolvedParts.set(historyCandidates[index]!, resolved.part)
    }
  }
  return messages.map(message => message.role === "user"
    ? { ...message, parts: message.parts.flatMap((part): MessagePart[] => !isAttachmentPart(part) ? [part] : resolvedParts.get(part) ? [resolvedParts.get(part)!] : []) }
    : message)
}
