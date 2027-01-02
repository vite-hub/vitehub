import type { RestCommentThread } from "./rest-transport.ts"
import type { CommentMessage, CommentThread, CommentUser } from "./client-types.ts"

declare const __VITEHUB_APP_BASE_URL__: string | undefined

/** What the Comments API session lets the person do on the page. */
export interface CommentsPageCan {
  comment: boolean
  resolve: boolean
  delete?: boolean
  /** `false` keeps every message as it was sent. */
  change?: false
}

/**
 * Whether the Comments API lets `user` do `action`, from the permissions of the page session and the ones that the API
 * sent with the thread. A guest never edits or deletes, because the server does not take a guest id as proof. The
 * server still decides.
 */
export function commentsApiCan(
  user: CommentUser | undefined,
  page: CommentsPageCan | undefined,
  action: "reply" | "resolve" | "edit" | "delete",
  { thread, message }: { thread: CommentThread, message?: CommentMessage },
): boolean {
  if (!user) return false
  const allowed = (thread as RestCommentThread).can ?? { comment: Boolean(page?.comment), resolve: Boolean(page?.resolve), delete: Boolean(page?.delete) }
  if (action === "reply") return thread.status === "open" && allowed.comment
  if (action === "resolve") return allowed.resolve
  const own = (entry: CommentMessage) => !user.guest && !entry.author.guest && entry.author.id === user.id
  if (!message || page?.change === false) return false
  if (action === "edit") return own(message) && allowed.comment
  const owns = thread.messages[0]?.id === message.id ? thread.messages.every(own) : own(message)
  return owns ? allowed.comment : allowed.delete === true && !user.guest
}

/** The app base, such as `/portal`, that Vite `base` or Nuxt `app.baseURL` sets. The Comments API of the app runs below it. */
export function appCommentsBase(): string {
  const base = typeof __VITEHUB_APP_BASE_URL__ === "undefined" ? "/" : __VITEHUB_APP_BASE_URL__
  return base.startsWith("/") && !base.startsWith("//") ? base.replace(/\/+$/, "") : ""
}
