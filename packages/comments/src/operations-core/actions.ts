/**
 * Attributes committed comment changes to their writer. Private session links travel only to the server hook.
 * A trusted server call without a writer cannot establish who acted.
 */
import { logFailure } from "@vite-hub/internal/runtime/request-log"
import { defineActions } from "whoacted"

import { personOf } from "../identity.ts"

import type { Action, Agent } from "whoacted"
import type { CommentActor, CommentUser } from "./types.ts"

const actions = defineActions({
  "thread.created": {},
  "thread.resolved": {},
  "thread.reopened": {},
  "thread.deleted": {},
  "message.replied": {},
  "message.edited": {},
  "message.deleted": {},
})

export type CommentActionEvent = Action<keyof typeof actions> & {
  threadId: string
  /** The affected message, including the first message of a new thread. */
  messageId?: string
}

export interface CommentWriter {
  by: CommentUser
  actor?: CommentActor
  /** Private origin of this write. Never copied to a message or the public actor. */
  session?: Agent["session"]
}

interface Change {
  threadId: string
  action: CommentActionEvent["action"]
  writer?: CommentWriter
  messageId?: string
  at: number
}

export type CommentActionHook = (event: CommentActionEvent) => void | Promise<void>

export async function reportAction(onAction: CommentActionHook | undefined, change: Change): Promise<void> {
  const { action, writer, threadId, messageId, at } = change
  if (!onAction || !writer) return
  const { actor, session } = writer
  const by = personOf(writer.by)
  try {
    const event = actions[action]({
      at, subject: action === "thread.created" ? threadId : messageId ?? threadId,
      principal: { id: by.id, ...(by.name && { name: by.name }), ...(by.guest && { kind: "guest" }) },
      ...(actor && {
        client: actor.via ?? actor.id,
        agent: { harness: actor.name ?? actor.id, ...(actor.model && { model: actor.model }), ...(session && !by.guest && { session }) },
      }),
    })
    await onAction({ ...event, threadId, ...(messageId && { messageId }) })
  }
  catch (error) {
    logFailure({ field: "comments", fields: { hook: "onAction", thread: threadId }, message: "Comments onAction failed", error }, () => globalThis.console.error("[vitehub] Comments onAction failed:", error))
  }
}
