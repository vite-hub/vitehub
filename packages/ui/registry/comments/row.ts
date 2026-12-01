import type { CommentThread } from "@vite-hub/comments/client";
import { plainText } from "./person.ts";
import type { CommentRowSlotScope } from "./types.ts";

export function threadPreview(thread: CommentThread): string {
  const text = thread.anchor.kind === "text" ? thread.anchor.exact : "";
  return plainText(thread.messages[0]?.body ?? "") || text;
}

export function rowSlotScope(thread: CommentThread): CommentRowSlotScope {
  return { thread, text: threadPreview(thread) };
}
