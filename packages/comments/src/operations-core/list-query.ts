import type { CommentListCursor, CommentListQuery, CommentThread, CommentUser } from "./types.ts"

export function compareCommentActivity(a: CommentListCursor, b: CommentListCursor): number {
  return b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
}

export function matchesCommentQuery(thread: CommentThread, query: CommentListQuery, user?: CommentUser): boolean {
  if (query.before && compareCommentActivity(thread, query.before) <= 0) return false
  if (query.subject && (thread.subject.kind !== query.subject.kind || thread.subject.id !== query.subject.id)) return false
  if (query.subjectKind !== undefined && thread.subject.kind !== query.subjectKind) return false
  if (query.page !== undefined && (thread.subject.kind !== "page" || thread.subject.id !== query.page)) return false
  if (query.revision && (thread.revision === undefined || thread.revision > query.revision.lte)) return false
  if (query.status && thread.status !== query.status) return false
  if (user && query.mine && thread.author.id !== user.id) return false
  if (user && query.mentions && !thread.messages.some(message => message.mentions.includes(user.id))) return false
  return true
}
