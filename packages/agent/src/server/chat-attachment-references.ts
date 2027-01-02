/*
 * Chat attachment references: keeps the bytes of a Chat attachment out of Chat State and Workflow payloads.
 *
 * This module owns:
 * - `fetchData` of a Chat attachment part, with the diagnostics of a failed download.
 * - the JSON reference that replaces a downloadable attachment while a durable steered delivery waits, and the way back.
 *
 * Callers rely on these invariants:
 * - Only an attachment that its Chat adapter can download again becomes a reference. Each other attachment keeps its data.
 * - An attachment whose provider metadata holds a URL keeps its data, because the URL can be signed.
 * - Restoring does not resolve the adapter or download. Both run on the first `fetchData()` call, so a failure belongs
 *   to the Invocation that reads the attachment.
 *
 * This module does not download attachments for a model, store files, or read the durable queue.
 */
import type { Adapter, Attachment } from "chat"

import { agentDiagnostics } from "../agent-diagnostics.ts"
import { retainedUserMessages } from "../internal/input-attachments.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { type AttachmentData, type AttachmentPart, isAttachmentData, isAttachmentPart, type Message } from "../messages.ts"
import type { AgentRunInput } from "../types.ts"

type AttachmentReference = Pick<Attachment, "fetchMetadata" | "mimeType" | "name" | "size" | "type">
type RehydratingAdapter = Adapter & { rehydrateAttachment?: (attachment: Attachment) => Attachment }

const referenceKey = "chatAttachmentReference"
const references = new WeakMap<NonNullable<AttachmentPart["fetchData"]>, AttachmentReference>()

function checkedFetchData(fetch: () => unknown): () => Promise<AttachmentData> {
  return async () => {
    let value: unknown
    try {
      value = await fetch()
    } catch (cause) {
      throw agentDiagnostics.AGENT_R0817({ message: "[vitehub] Chat attachment fetchData() failed.", cause })
    }
    if (!isAttachmentData(value)) {
      throw agentDiagnostics.AGENT_R0816({ message: "[vitehub] Chat attachment fetchData() did not return supported attachment data." })
    }
    return value
  }
}

export function chatAttachmentFetchData(attachment: Attachment): AttachmentPart["fetchData"] {
  if (typeof attachment.fetchData !== "function") return
  const fetchData = checkedFetchData(() => attachment.fetchData?.())
  const { fetchMetadata, mimeType, name, size, type } = attachment
  if (fetchMetadata && !Object.values(fetchMetadata).some(value => URL.canParse(value))) {
    references.set(fetchData, { fetchMetadata, mimeType, name, size, type })
  }
  return fetchData
}

function mapAttachments<CALL_OPTIONS>(input: AgentRunInput<CALL_OPTIONS>, map: (part: AttachmentPart, message: Message) => AttachmentPart): AgentRunInput<CALL_OPTIONS> {
  const mapMessage = (message: Message): Message => ({
    ...message,
    parts: message.parts.map(part => isAttachmentPart(part) ? map(part, message) : part),
  })
  return {
    ...input,
    ...(input.messages ? { messages: input.messages.map(mapMessage) } : {}),
    ...(input.message && typeof input.message !== "string" ? { message: mapMessage(input.message) } : {}),
    ...(Array.isArray(input.prompt) ? { prompt: input.prompt.map(mapMessage) } : {}),
  }
}

export function referenceChatAttachments(input: AgentRunInput, adapter: RehydratingAdapter, messageId?: string): AgentRunInput {
  const messages = input.messages ?? []
  const current = messageId ? messages.find(message => message.id === messageId) : messages.findLast(message => message.role === "user")
  const pending = new Set([...retainedUserMessages(messages, messageId), current])
  return mapAttachments(input, (part, message) => {
    const marked = pending.has(message) ? { ...part, pendingChatAttachment: true } : part
    const reference = part.fetchData && references.get(part.fetchData)
    if (!reference || !adapter.rehydrateAttachment) return marked
    try {
      if (typeof adapter.rehydrateAttachment(structuredClone(reference)).fetchData !== "function") return marked
    } catch {
      return marked
    }
    const { data: _data, fetchData: _fetchData, fetchMetadata: _fetchMetadata, url: _url, ...rest } = marked
    return { ...rest, [referenceKey]: reference }
  })
}

export function restoreChatAttachments<CALL_OPTIONS>(
  input: AgentRunInput<CALL_OPTIONS>,
  resolveAdapter: () => Promise<RehydratingAdapter | undefined>,
): AgentRunInput<CALL_OPTIONS> {
  let adapter: Promise<RehydratingAdapter | undefined> | undefined
  return mapAttachments(input, (part) => {
    const { [referenceKey]: reference, ...rest }: AttachmentPart & { [referenceKey]?: unknown } = part
    if (!isRuntimeRecord(reference)) return part
    return {
      ...rest,
      fetchData: checkedFetchData(async () => {
        adapter ??= resolveAdapter()
        // SAFETY: referenceChatAttachments wrote this record from the Attachment of the same Chat adapter.
        return await (await adapter)?.rehydrateAttachment?.(reference as unknown as Attachment).fetchData?.()
      }),
    }
  })
}
