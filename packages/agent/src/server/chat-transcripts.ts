/*
 * Chat transcripts: records the messages of a chat Channel in the transcript store of Chat SDK.
 *
 * This module owns:
 * - the transcript recorder of a Chat, and the State keys of the participants and admissions of a thread.
 * - the thread and adapter wrappers that record each message that ViteHub posts or edits.
 *
 * Callers rely on these invariants:
 * - A transcript failure never stops a delivery.
 * - An edit appends the message again with the same ID, and the reader keeps the last one. A stream is recorded when
 *   it ends.
 * - The participant list of a thread can have a duplicate key after a race. It never loses a key.
 * - A fallback post with a deadline records its text only after the provider accepts the delivery.
 *
 * This module does not decide whether transcripts are on, read transcripts, or resolve the Chat State.
 */
import { Chat } from "chat"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import type { Adapter, Message as ChatSdkMessage, MessageContext, StateAdapter, Thread } from "chat"

/** Appends the messages of a chat Channel to Chat SDK's transcript store, for the people who wrote them. */
interface TranscriptRecorder {
  chat?: Chat
  inbound(thread: Thread, message: ChatSdkMessage, context?: MessageContext): Promise<void>
  outbound(adapter: Adapter, threadId: string, id: string | undefined, text: string, userKey: string | null): Promise<void>
}

export function channelTranscriptParticipantsKey(prefix: string, threadId: string): string {
  return `${prefix}transcripts:thread:${threadId}`
}

export function channelTranscriptAdmissionKey(prefix: string, threadId: string): string {
  return `${prefix}transcripts:admitted:${threadId}`
}

export function createTranscriptRecorder(state: StateAdapter, keyPrefix: string): TranscriptRecorder {
  const recorder: TranscriptRecorder = {
    async inbound(thread, message, context) {
      const history = recorder.chat?.history.user
      if (!history) return
      for (const entry of [...(context?.skipped ?? []), message]) {
        // A transcript failure never stops a delivery.
        try {
          const saved = await history.append(thread, entry)
          if (saved?.userKey) {
            // Keep the lookup as long as the transcripts. Atomic appends may race into duplicates, never lost keys.
            const index = channelTranscriptParticipantsKey(keyPrefix, thread.id)
            const participants = await state.getList<string>(index)
            if (!participants.includes(saved.userKey)) await state.appendToList(index, saved.userKey)
          }
        }
        catch {}
      }
    },
    async outbound(adapter, threadId, id, text, userKey) {
      const history = recorder.chat?.history.user
      if (!history || !userKey || !text) return
      try {
        // SAFETY: The transcript store reads the adapter name and the id of the thread, which this stand-in has.
        await history.append({ adapter, id: threadId } as unknown as Thread, { ...(id ? { platformMessageId: id } : {}), role: "assistant", text }, { userKey })
        const index = channelTranscriptParticipantsKey(keyPrefix, threadId)
        const participants = await state.getList<string>(index)
        if (!participants.includes(userKey)) await state.appendToList(index, userKey)
      }
      catch {}
    },
  }
  return recorder
}

export const transcriptRecorders = new WeakMap<Chat, TranscriptRecorder>()

// Deadline-bound fallback posts defer recording until the provider delivery is accepted.
export const transcriptThreads = new WeakMap<Thread, { thread: Thread, recorder: TranscriptRecorder, userKey: string | null }>()

function sentText(sent: unknown): string {
  return isRuntimeRecord(sent) && typeof sent.text === "string" ? sent.text : ""
}

/** A message that the thread sent. Editing it records the new text under the same id. */
function recordTranscriptsOfSent<T>(sent: T, adapter: Adapter, threadId: string, recorder: TranscriptRecorder, userKey: string | null): T {
  if (!isRuntimeRecord(sent) || typeof sent.edit !== "function") return sent
  return new Proxy(sent as object, {
    get(target, property) {
      const value = Reflect.get(target, property, target)
      if (property === "edit" && typeof value === "function") {
        return async (content: unknown) => {
          const edited = await value.call(target, content)
          await recorder.outbound(adapter, threadId, typeof Reflect.get(target, "id") === "string" ? String(Reflect.get(target, "id")) : undefined, postableText(content) || sentText(edited), userKey)
          return edited
        }
      }
      return typeof value === "function" ? value.bind(target) : value
    },
  }) as T
}

/**
 * The thread, recording each message that it posts as an assistant message in the transcripts. The adapter of the thread
 * records what ViteHub posts or edits through it, such as a placeholder and its final text. An edit appends the message
 * again with the same id, and the reader keeps the last one.
 */
export function recordTranscriptsOfThread(thread: Thread, recorder: TranscriptRecorder, userKey: string | null): Thread {
  const recorded = new Proxy(thread, {
    get(target, property) {
      if (property === "post" || property === "reply") {
        return async (...args: unknown[]) => {
          const sent = await (Reflect.get(target, property, target) as (...input: unknown[]) => Promise<unknown>).apply(target, args)
          await recorder.outbound(target.adapter, target.id, isRuntimeRecord(sent) && typeof sent.id === "string" ? sent.id : undefined, postableText(args.at(-1)) || sentText(sent), userKey)
          return recordTranscriptsOfSent(sent, target.adapter, target.id, recorder, userKey)
        }
      }
      if (property === "adapter") return recordTranscriptsOfAdapter(target.adapter, target.id, recorder, userKey)
      const value = Reflect.get(target, property, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  transcriptThreads.set(recorded, { thread, recorder, userKey })
  return recorded
}

function postableText(message: unknown): string {
  if (typeof message === "string") return message
  if (!isRuntimeRecord(message)) return ""
  for (const key of ["markdown", "raw"]) if (typeof message[key] === "string") return message[key]
  return ""
}

/**
 * The adapter, recording each message that it posts or edits as an assistant message of the thread. An edit appends the
 * message again with the same id, and the reader keeps the last one. A stream is recorded when it ends.
 */
function recordTranscriptsOfAdapter(adapter: Adapter, sourceThreadId: string, recorder: TranscriptRecorder, userKey: string | null): Adapter {
  // The captured participant belongs to the wrapped thread; a different destination establishes no ownership.
  return new Proxy(adapter, {
    get(target, property) {
      const value = Reflect.get(target, property, target)
      if (typeof value !== "function") return value
      if (property === "postMessage") {
        return async (threadId: string, message: unknown) => {
          const sent = await target.postMessage(threadId, message as never)
          await recorder.outbound(target, threadId, typeof sent?.id === "string" ? sent.id : undefined, postableText(message), threadId === sourceThreadId ? userKey : null)
          return sent
        }
      }
      if (property === "editMessage") {
        return async (threadId: string, messageId: string, message: unknown) => {
          const sent = await target.editMessage(threadId, messageId, message as never)
          await recorder.outbound(target, threadId, messageId, postableText(message), threadId === sourceThreadId ? userKey : null)
          return sent
        }
      }
      if (property === "stream") {
        return async (threadId: string, textStream: AsyncIterable<unknown>, options?: unknown) => {
          let streamed = ""
          const collected = (async function* () {
            for await (const chunk of textStream) {
              if (typeof chunk === "string") streamed += chunk
              else if (isRuntimeRecord(chunk) && chunk.type === "markdown_text" && typeof chunk.text === "string") streamed += chunk.text
              yield chunk
            }
          })()
          // SAFETY: The adapter declares `stream` for the same arguments that this wrapper forwards.
          const sent = await (target.stream as (...args: unknown[]) => Promise<{ id?: string }>)(threadId, collected, options)
          await recorder.outbound(target, threadId, typeof sent?.id === "string" ? sent.id : undefined, streamed, threadId === sourceThreadId ? userKey : null)
          return sent
        }
      }
      return value.bind(target)
    },
  })
}
