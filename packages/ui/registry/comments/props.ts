import type { CommentsState } from "@vite-hub/ui/headless";
import type { AvatarStackPerson } from "../avatar-stack/types.ts";

export interface CommentFiltersProps {
  comments?: CommentsState;
}

export interface CommentListProps {
  comments?: CommentsState;
  navigate?: (href: string) => void;
}

export interface CommentToolbarProps {
  comments?: CommentsState;
  pageComposerOnEntry?: boolean;
  people?: AvatarStackPerson[];
}
