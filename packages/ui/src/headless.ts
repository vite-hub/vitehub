export { createAttachmentList, type PendingAttachment } from "./composables/attachments.ts";
export { default as MessageScroller } from "../registry/chat/MessageScroller.vue";
export { default as MessageScrollerButton } from "../registry/chat/MessageScrollerButton.vue";
export { default as MessageScrollerContent } from "../registry/chat/MessageScrollerContent.vue";
export { default as MessageScrollerItem } from "../registry/chat/MessageScrollerItem.vue";
export { default as MessageScrollerViewport } from "../registry/chat/MessageScrollerViewport.vue";
export type {
  MessageScrollerButtonProps,
  MessageScrollerButtonSlots,
  MessageScrollerContentProps,
  MessageScrollerItemProps,
  MessageScrollerPartSlots,
  MessageScrollerProps,
  MessageScrollerScope,
  MessageScrollerSlots,
} from "../registry/chat/types.ts";
export { calculatePrependScrollTop, useMessageScroller } from "./headless/message-scroller.ts";
export type { MessageScrollBehavior, MessageScrollerContext, MessageScrollPosition } from "./headless/message-scroller.ts";
export * from "./headless/comments.ts";
export {
  type CommentCardAnchor,
  type CommentCardCorner,
  type CommentCardInset,
  type CommentCardKind,
  type PlaceholderContext,
  commentImageCover,
  commentPasteBody,
  commentPasteText,
  commentPlaceholder,
  placeCommentCard,
} from "./headless/comment-card.ts";
export * from "./headless/comment-visibility.ts";
export * from "./headless/choices-input.ts";
export * from "./headless/relative-time.ts";
export { useInlineEdit } from "../registry/inline-edit/use-inline-edit.ts";
export type { InlineEditStatus } from "../registry/inline-edit/types.ts";
export type { UseInlineEditOptions, UseInlineEditReturn } from "../registry/inline-edit/use-inline-edit.ts";
