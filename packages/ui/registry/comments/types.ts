import type { CommentStatus, CommentThread, CommentUser } from "@vite-hub/comments/client";
import type { CommentsState } from "@vite-hub/ui/headless";
import type { AvatarStackPerson } from "../avatar-stack/types.ts";
import type { VNode } from "vue";

export interface CommentPinProps {
  number?: number;
  author?: CommentUser;
  status?: CommentStatus;
  excerpt?: string;
  active?: boolean;
  draft?: boolean;
}

export interface CommentPinEmits {
  select: [];
  hover: [];
  leave: [];
}

export type CommentSelectionBarSide = "top" | "bottom";

export interface CommentSelectionBarProps {
  suggest?: boolean;
  side?: CommentSelectionBarSide;
}

export interface CommentSelectionBarEmits {
  comment: [];
  suggest: [];
}

export interface CommentSelectionBarSlots {
  "comment-icon"?: () => unknown;
  "suggest-icon"?: () => unknown;
}

export interface CommentRowSlotScope {
  thread: CommentThread;
  text: string;
}

export interface CommentRowSlots {
  row?: (scope: CommentRowSlotScope) => VNode[];
  preview?: (scope: CommentRowSlotScope) => VNode[];
}

export interface CommentRowProps {
  thread: CommentThread;
  detached?: boolean;
  site?: boolean;
  unnumbered?: boolean;
}

export interface CommentRowPartSlots {
  preview?: () => unknown;
}

export interface CommentFiltersProps {
  comments?: CommentsState;
}

export interface CommentListProps {
  comments?: CommentsState;
  navigate?: (href: string) => void;
}

export interface CommentListEmits {
  select: [event: { thread: CommentThread }];
}

export type CommentListSlots = CommentRowSlots;

export interface CommentToolbarProps {
  comments?: CommentsState;
  pageComposerOnEntry?: boolean;
  people?: AvatarStackPerson[];
}

export interface CommentToolbarSlots {
  default?: () => unknown;
  "mode-icon"?: () => unknown;
  "list-icon"?: () => unknown;
  "page-icon"?: () => unknown;
}

export interface CommentTriggerProps {
  active?: boolean;
  count?: number;
  unseen?: number;
  iconOnly?: boolean;
  href?: string;
}

export interface CommentTriggerSlots {
  default?: () => unknown;
  icon?: () => unknown;
  count?: (scope: { count: number }) => unknown;
}
