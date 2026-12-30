import type { CommentsClient, CommentSubject, CommentUser } from "@vite-hub/comments/client";
import type { CommentsState } from "@vite-hub/ui/headless";
import type { Component, VNode } from "vue";
import type * as Contract from "./types.ts";

export { default as CommentFilters } from "./CommentFilters.vue";
export { default as CommentList } from "./CommentList.vue";
export { default as CommentPin } from "./CommentPin.vue";
export { default as CommentSelectionBar } from "./CommentSelectionBar.vue";
export { default as CommentTrigger } from "./CommentTrigger.vue";
export { default as CommentToolbar } from "./CommentToolbar.vue";
export type * from "./props.ts";
export type * from "./types.ts";
export type CommentComposerProps = Contract.CommentComposerProps & { editImages?: boolean };
export type CommentComposerSlots = Contract.CommentComposerSlots<VNode[]>;
export type CommentListSlots = Contract.CommentListSlots<VNode[]>;
export type CommentPanelProps = Contract.CommentPanelProps<Component> & {
  comments?: CommentsState;
  client?: CommentsClient;
  subject?: CommentSubject;
  user?: CommentUser;
};
export type CommentReplySlots = Contract.CommentReplySlots<VNode[]>;
export type CommentRowSlots = Contract.CommentRowSlots<VNode[]>;
export type CommentThreadSlots = Contract.CommentThreadSlots<VNode[]>;
