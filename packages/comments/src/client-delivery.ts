/** Delivery state shared by the outbox, thread overlays and recovery views. */
import { replyKey } from "./reply-id.ts"

import type { CommentsOutboxEntry, CommentsOutboxOptions } from "./client-outbox.ts"
import type { CommentDelivery, CommentDeliveryError } from "./client-types.ts"

export function deliveryError(error: unknown): CommentDeliveryError & { retryAfter?: number } {
  const field = (name: string): unknown => error && typeof error === "object" ? Reflect.get(error, name) : undefined
  const status = field("status")
  const code = field("code")
  const why = field("why") ?? field("message")
  const fix = field("fix")
  const retryAfter = field("retryAfter")
  return {
    status: typeof status === "number" ? status : 0,
    why: typeof why === "string" && why ? why : String(error),
    ...(typeof code === "string" ? { code } : {}),
    ...(typeof fix === "string" ? { fix } : {}),
    ...(typeof retryAfter === "number" && retryAfter >= 0 ? { retryAfter } : {}),
  }
}

export function outcomeOf(status: number, scope: CommentsOutboxOptions["quotaScope"]): "wait" | "hold" | "fail" {
  if (status === 401 || (status === 402 && scope !== "entry")) return "hold"
  if (status === 408 || status === 429) return "wait"
  return status >= 400 && status < 500 ? "fail" : "wait"
}

/** The state shown with a draft thread or reply. */
export function commentDelivery(entry: CommentsOutboxEntry): CommentDelivery {
  return {
    status: entry.status === "failed" ? "failed" : "pending",
    requestId: entry.requestId,
    files: entry.files,
    ...(entry.sendingSince !== undefined ? { sendingSince: entry.sendingSince } : {}),
    ...(entry.error ? { error: entry.error } : {}),
  }
}

export interface CommentDeliveryClock {
  now: number
  online: boolean
  /** Only the active attempt can stall. Default 5000 ms. */
  stallAfter?: number
}

/** A slow attempt, an offline draft or a refused message needs attention. A draft waiting its turn does not. */
export function commentNeedsAttention(delivery: CommentDelivery | CommentsOutboxEntry, clock: CommentDeliveryClock) {
  if (!clock.online || delivery.status === "failed" || delivery.error || ("held" in delivery && delivery.held)) return true
  return delivery.sendingSince !== undefined && clock.now - delivery.sendingSince > (clock.stallAfter ?? 5000)
}

/** Count each draft once. Prefer a refused message as the reason to open its thread. */
export function indexCommentDeliveries(
  threads: Iterable<{ id: string, messages: readonly { delivery?: CommentDelivery }[] }>,
  entries: readonly CommentsOutboxEntry[],
  clock: CommentDeliveryClock,
) {
  const reasonByThread = new Map<string, string>()
  const listed = new Set<string>()
  for (const thread of threads) {
    let reason: CommentDelivery | undefined
    for (const { delivery } of thread.messages) {
      if (!delivery || !commentNeedsAttention(delivery, clock)) continue
      listed.add(delivery.requestId)
      if (!reason || (delivery.status === "failed" && reason.status !== "failed")) reason = delivery
    }
    if (reason) reasonByThread.set(thread.id, reason.requestId)
  }
  const unlisted = entries.filter(entry => !listed.has(entry.requestId) && commentNeedsAttention(entry, clock))
  return { reasonByThread, unlisted, count: listed.size + unlisted.length }
}

/** Index one account's pending threads and replies, including replies to a draft the server already knows. */
export function indexCommentsOutbox(entries: readonly CommentsOutboxEntry[], options: {
  accepted: (entry: CommentsOutboxEntry) => string | undefined
  resolve?: (threadId: string) => string
  replyIds?: ReadonlyMap<string, string>
}) {
  const creates: Array<CommentsOutboxEntry & { kind: "create" }> = []
  const parents = new Map<string, string>()
  const replies = new Map<string, Array<{ entry: CommentsOutboxEntry & { kind: "reply" }, messageId?: string }>>()
  for (const entry of entries) {
    if (entry.kind !== "create") continue
    const thread = options.accepted(entry)
    if (thread) parents.set(entry.id, thread)
    else creates.push(entry)
  }
  for (const entry of entries) {
    if (entry.kind !== "reply" || options.accepted(entry)) continue
    const id = options.resolve?.(entry.input.threadId) ?? entry.input.threadId
    const thread = parents.get(id) ?? id
    const messageId = options.replyIds?.get(replyKey(thread, entry.requestId))
    const waiting = replies.get(thread) ?? []
    waiting.push({ entry, messageId })
    replies.set(thread, waiting)
  }
  return { creates, replies }
}
