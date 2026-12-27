import { computed } from "vue";
import type { CommentsState } from "../headless/comments.ts";
import { createCommentAttachments, type CommentUpload } from "./comment-attachments-core.ts";

export function useCommentAttachments(state: CommentsState, props: { upload?: CommentUpload; queueFiles: boolean }) {
  const core = createCommentAttachments({
    outboxEnabled: () => state.outbox.enabled,
    queueFiles: () => props.queueFiles,
    supportsAttachments: () => state.client.transport.supportsAttachments,
    upload: () => props.upload,
  });
  return { enabled: computed(core.enabled), prepare: core.prepare, queued: core.queued };
}
