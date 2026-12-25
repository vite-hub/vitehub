import type { CommentDelivery, CommentMessage, CommentStatus, CommentThread, CommentUser } from "@vite-hub/comments/client";
import type { CommentCan, CommentCardAnchor, CommentCardInset, CommentCardKind, CommentComposerSubmit, CommentComposerVariant, PlaceholderContext } from "@vite-hub/ui/comments/core";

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

export interface CommentSelectionHintProps {
  side: CommentSelectionBarSide;
  hint: string;
  shortcut: string;
}

export interface CommentSelectionBarSlots {
  "comment-icon"?: () => unknown;
  "suggest-icon"?: () => unknown;
}

export interface CommentRowSlotScope {
  thread: CommentThread;
  text: string;
}

export interface CommentRowSlots<Children = unknown> {
  row?: (scope: CommentRowSlotScope) => Children;
  preview?: (scope: CommentRowSlotScope) => Children;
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

export interface CommentListEmits {
  select: [event: { thread: CommentThread }];
}

export type CommentListSlots<Children = unknown> = CommentRowSlots<Children>;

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

type Done = Promise<unknown> | void;

export type CommentComposerSize = "sm" | "md";

export type CommentComposerFrame = "field" | "none";

export interface CommentMentionItemScope {
  person: CommentUser;
  active: boolean;
}

export interface CommentMentionEmptyScope {
  query: string;
  failed: boolean;
}

export type CommentComposerSlots<Children = unknown> = {
  extra?: () => Children;
  actions?: () => Children;
  "mention-item"?: (scope: CommentMentionItemScope) => Children;
  "mention-empty"?: (scope: CommentMentionEmptyScope) => Children;
};

export interface CommentComposerProps {
  modelValue?: string;
  mentions?: string[];
  files?: File[];
  user?: CommentUser;
  variant?: CommentComposerVariant;
  placeholder?: string;
  label?: string;
  maxlength?: number;
  attachLabel?: string;
  submitLabel?: string;
  submitTitle?: string;
  previewImage?: (image: HTMLImageElement, name: string) => void;
  bubbleEscape?: boolean;
  busy?: boolean;
  error?: string;
  autofocus?: boolean;
  guard?: boolean;
  people?: CommentUser[];
  participants?: string[];
  users?: (query: string) => Promise<CommentUser[]>;
  attachments?: boolean;
  accept?: string;
  allowEmpty?: boolean;
  layout?: "box" | "row";
  size?: CommentComposerSize;
  frame?: CommentComposerFrame;
}

export interface CommentComposerEmits {
  "update:modelValue": [value: string];
  "update:mentions": [value: string[]];
  "update:files": [value: File[]];
  submit: [value: CommentComposerSubmit];
  cancel: [];
}

export interface CommentAttachmentLink {
  url: string;
  name?: string;
  type?: string;
}

export type CommentAttachmentUrl = (key: string) => string | CommentAttachmentLink | undefined;

export interface CommentReplySlotScope {
  message: CommentMessage;
}

export interface CommentStatusSlotScope {
  message: CommentMessage;
  delivery: CommentDelivery;
  retry?: () => Promise<void>;
  dismiss?: () => Promise<boolean>;
  edit?: (body: string, mentions?: string[]) => Promise<boolean>;
}

export type CommentReplySlots<Children = unknown> = {
  body?: (scope: CommentReplySlotScope) => Children;
  attachments?: (scope: CommentReplySlotScope) => Children;
  footer?: (scope: CommentReplySlotScope) => Children;
  status?: (scope: CommentStatusSlotScope) => Children;
};

export interface CommentReplyProps {
  message: CommentMessage;
  user?: CommentUser;
  editable?: boolean;
  deletable?: boolean;
  compact?: boolean;
  confirmDelete?: boolean;
  size?: CommentComposerSize;
  people?: CommentUser[];
  users?: (query: string) => Promise<CommentUser[]>;
  attachmentUrl?: CommentAttachmentUrl;
  onEdit?: (messageId: string, body: string, mentions: string[]) => Done;
  onDelete?: (messageId: string) => Done;
}

export interface CommentThreadMenuItem {
  label: string;
  icon?: string;
  onSelect: () => void | Promise<void>;
}

export interface CommentThreadSlotScope {
  thread: CommentThread;
}

export type CommentThreadSlots<Children = unknown> = CommentReplySlots<Children> & CommentComposerSlots<Children> & {
  actions?: (scope: CommentThreadSlotScope) => Children;
  anchor?: (scope: CommentThreadSlotScope) => Children;
  after?: (scope: CommentThreadSlotScope) => Children;
};

export interface CommentThreadProps {
  thread: CommentThread;
  user?: CommentUser;
  preview?: boolean;
  readOnly?: boolean;
  can?: CommentCan;
  busy?: boolean;
  error?: string;
  detached?: boolean;
  people?: CommentUser[];
  users?: (query: string) => Promise<CommentUser[]>;
  attachments?: boolean;
  accept?: string;
  attachmentUrl?: CommentAttachmentUrl;
  navigation?: "close" | "back";
  dismissible?: boolean;
  size?: CommentComposerSize;
  reply?: string;
  defaultReply?: string;
  mentions?: string[];
  defaultMentions?: string[];
  files?: File[];
  defaultFiles?: File[];
  onReply?: (body: string, mentions: string[], files: File[]) => Done;
  onEdit?: (messageId: string, body: string, mentions: string[]) => Done;
  onDelete?: (messageId: string) => Done;
  onCopyLink?: () => void | Promise<void>;
  onDeleteThread?: () => void | Promise<void>;
  menu?: CommentThreadMenuItem[];
  onResolve?: () => Done;
  onReopen?: () => Done;
}

export interface CommentThreadEmits {
  close: [];
  "update:reply": [value: string];
  "update:mentions": [value: string[]];
  "update:files": [value: File[]];
}

export interface CommentCardProps {
  kind: CommentCardKind;
  anchor?: CommentCardAnchor | null;
  inset?: CommentCardInset;
  label?: string;
}

export interface CommentCardEmits {
  close: [];
}

export interface CommentCardComposerProps {
  modelValue?: string;
  defaultValue?: string;
  mentions?: string[];
  defaultMentions?: string[];
  files?: File[];
  defaultFiles?: File[];
  user?: CommentUser;
  people?: CommentUser[];
  users?: (query: string) => Promise<CommentUser[]>;
  accept?: string;
  attachments?: boolean;
  autofocus?: boolean;
  guard?: boolean;
  size?: CommentComposerSize;
  busy?: boolean;
  error?: string;
  context?: PlaceholderContext;
}

export interface CommentCardComposerEmits {
  "update:modelValue": [value: string];
  "update:mentions": [mentions: string[]];
  "update:files": [files: File[]];
  submit: [sent: CommentComposerSubmit];
  cancel: [];
}

export type CommentPanelVariant = "docked" | "floating";

/** The scope of the `group-header` slot: the label that `group` gave, and the threads under it. */
export interface CommentGroupSlotScope {
  group: string;
  threads: CommentThread[];
}

/** Puts a thread under a heading of the list, such as `"From earlier versions"`. `undefined` keeps it in the first, unnamed group. */
export type CommentGroup = (thread: CommentThread) => string | undefined;

/** A place that comments come from, such as an app or a service. The panel shows it as a chip that turns on and off. */
export interface CommentSource<Icon = never> {
  id: string;
  label: string;
  /** An icon name, or a component that draws the icon. */
  icon?: string | Icon;
}

export interface CommentPanelProps<Icon = never> {
  variant?: CommentPanelVariant;
  thread?: string | null;
  status?: CommentStatus;
  title?: string;
  heading?: boolean;
  composer?: boolean;
  readOnly?: boolean;
  upload?: (files: File[]) => Promise<string[]>;
  queueFiles?: boolean;
  accept?: string;
  attachmentUrl?: CommentAttachmentUrl;
  allowEmpty?: boolean;
  people?: CommentUser[];
  can?: CommentCan;
  group?: CommentGroup;
  inline?: boolean;
  unnumbered?: boolean;
  sources?: CommentSource<Icon>[];
  activeSources?: string[];
  defaultActiveSources?: string[];
}

export interface CommentPanelEmits {
  "update:thread": [id: string | null];
  "update:status": [status: CommentStatus];
  "update:activeSources": [ids: string[]];
  select: [thread: CommentThread];
}

export type CommentPanelSlots<Children = unknown> = CommentThreadSlots<Children> & CommentRowSlots<Children> & {
  "group-header"?: (scope: CommentGroupSlotScope) => Children;
  "list-actions"?: () => Children;
};
