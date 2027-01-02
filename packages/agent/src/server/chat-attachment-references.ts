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
 * - A ViteHub version that cannot restore a reference finds text data with a size above each limit. Its Driver then
 *   fails the turn, so after a rollback the person gets the error reply, not an answer that ignores the attachment.
 *   A Driver that skips unreadable attachments of earlier messages sends the note next to the reference to the model.
 * - `readHistoryAttachments` downloads the attachments of already answered messages and leaves out each one that fails,
 *   so an expired photo cannot fail a later turn in any Driver. The attachments of this turn stay lazy and required.
 *
 * This module does not resolve the attachments of this turn for a model, store files, or read the durable queue.
 */
import type { Adapter, Attachment } from "chat"

import { agentDiagnostics } from "../agent-diagnostics.ts"
import { historyUserMessages } from "../internal/input-attachments.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import { type AttachmentData, type AttachmentPart, isAttachmentData, isAttachmentPart, type Message, type MessagePart } from "../messages.ts"
import type { AgentRunInput } from "../types.ts"

type AttachmentReference = Pick<Attachment, "fetchMetadata" | "mimeType" | "name" | "size" | "type">
type RehydratingAdapter = Adapter & { rehydrateAttachment?: (attachment: Attachment) => Attachment }

const referenceKey = "chatAttachmentReference"
const unrestoredAttachment = { data: "[vitehub] This version cannot read the stored attachment.", size: Number.MAX_SAFE_INTEGER }
const noteKey = "chatAttachmentNote"
const unrestoredNote = { [noteKey]: true, text: "[The attachment of this message could not be read. Ask the person to send it again.]", type: "text" as const }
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

function mapAttachments<CALL_OPTIONS>(input: AgentRunInput<CALL_OPTIONS>, map: (part: AttachmentPart) => MessagePart[]): AgentRunInput<CALL_OPTIONS> {
  const mapMessage = (message: Message): Message => ({
    ...message,
    parts: message.parts.flatMap(part => isAttachmentPart(part) ? map(part) : noteKey in part ? [] : [part]),
  })
  return {
    ...input,
    ...(input.messages ? { messages: input.messages.map(mapMessage) } : {}),
    ...(input.message && typeof input.message !== "string" ? { message: mapMessage(input.message) } : {}),
    ...(Array.isArray(input.prompt) ? { prompt: input.prompt.map(mapMessage) } : {}),
  }
}

export function referenceChatAttachments(input: AgentRunInput, adapter: RehydratingAdapter): AgentRunInput {
  const rehydrate = adapter.rehydrateAttachment?.bind(adapter)
  if (!rehydrate) return input
  return mapAttachments(input, (part) => {
    const reference = part.fetchData && references.get(part.fetchData)
    if (!reference) return [part]
    try {
      if (typeof rehydrate(structuredClone(reference)).fetchData !== "function") return [part]
    } catch {
      return [part]
    }
    const { data: _data, fetchData: _fetchData, fetchMetadata: _fetchMetadata, url: _url, ...rest } = part
    return [{ ...rest, ...unrestoredAttachment, [referenceKey]: reference }, unrestoredNote]
  })
}

export function restoreChatAttachments<CALL_OPTIONS>(
  input: AgentRunInput<CALL_OPTIONS>,
  resolveAdapter: () => Promise<RehydratingAdapter | undefined>,
): AgentRunInput<CALL_OPTIONS> {
  let adapter: Promise<RehydratingAdapter | undefined> | undefined
  return mapAttachments(input, (part) => {
    const { [referenceKey]: reference, data: _data, size: _size, ...rest }: AttachmentPart & { [referenceKey]?: unknown } = part
    if (!isRuntimeRecord(reference)) return [part]
    return [{
      ...rest,
      ...(typeof reference.size === "number" ? { size: reference.size } : {}),
      fetchData: checkedFetchData(async () => {
        adapter ??= resolveAdapter().catch((error) => {
          adapter = undefined
          throw error
        })
        // SAFETY: referenceChatAttachments wrote this record from the Attachment of the same Chat adapter.
        return await (await adapter)?.rehydrateAttachment?.(reference as unknown as Attachment).fetchData?.()
      }),
    }]
  })
}

export async function readHistoryAttachments<CALL_OPTIONS>(input: AgentRunInput<CALL_OPTIONS>, messageId?: string): Promise<AgentRunInput<CALL_OPTIONS>> {
  if (!input.messages) return input
  const history = new Set(historyUserMessages(input.messages, messageId))
  const read = async ({ fetchData, ...part }: AttachmentPart): Promise<MessagePart[]> => {
    if (!fetchData) return [part]
    try {
      return [{ ...part, data: await fetchData() }]
    } catch {
      return []
    }
  }
  return {
    ...input,
    messages: await Promise.all(input.messages.map(async message => history.has(message)
      ? { ...message, parts: (await Promise.all(message.parts.map(part => isAttachmentPart(part) ? read(part) : [part]))).flat() }
      : message)),
  }
}
