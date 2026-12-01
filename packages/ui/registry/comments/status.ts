import type { CommentDelivery, CommentMessage, CommentThread } from "@vite-hub/comments/client";

export function messagesSinceResolved(thread: Pick<CommentThread, "status" | "resolvedAt" | "messages">): CommentMessage[] {
  const { resolvedAt } = thread;
  if (thread.status !== "resolved" || resolvedAt === undefined) return [];
  return thread.messages.filter(message => message.createdAt > resolvedAt);
}

export const repliedSinceResolved = (thread: Pick<CommentThread, "status" | "resolvedAt" | "messages">): boolean =>
  messagesSinceResolved(thread).length > 0;

export function commentTitle(thread: Pick<CommentThread, "n">): string {
  return thread.n ? `Comment ${thread.n}` : "Comment";
}

export function commentHeading(thread: Pick<CommentThread, "n">): string {
  return thread.n ? `#${thread.n}` : "Comment";
}

export function deliveryAttributes(delivery: CommentDelivery | undefined) {
  return { "data-failed": delivery?.status === "failed" ? "true" : undefined, "data-pending": delivery?.status === "pending" ? "true" : undefined };
}
