import type { ChatStatus, FileUIPart } from "ai";

export interface PromptInputProps {
  modelValue?: string;
  defaultValue?: string;
  files?: readonly FileUIPart[];
  defaultFiles?: readonly FileUIPart[];
  status?: ChatStatus;
  accept?: string;
  single?: boolean;
  filterFiles?: (files: readonly File[]) => readonly File[];
  disabled?: boolean;
  readonly?: boolean;
  placeholder?: string;
  submitLabel?: string;
}

export interface PromptInputSubmitEvent {
  text: string;
  files: readonly FileUIPart[];
}

export interface PromptInputEmits {
  "update:modelValue": [value: string];
  "update:files": [files: readonly FileUIPart[]];
  submit: [event: PromptInputSubmitEvent];
  stop: [];
  retry: [];
  error: [event: { error: unknown }];
}

export interface PromptInputSlotScope {
  canSubmit: boolean;
  preparing: boolean;
  status: ChatStatus;
}

export interface PromptInputSlots {
  default?: (scope: PromptInputSlotScope) => unknown;
}

export interface PromptInputAttachmentsProps {
  disabled?: boolean;
}

export interface PromptInputAttachProps {
  variant?: "outline" | "ghost";
  disabled?: boolean;
  label?: string;
}

export interface PromptInputAttachSlots {
  default?: () => unknown;
}

export interface PromptInputSubmitProps {
  disabled?: boolean;
}

export type PromptInputTextareaProps = Record<never, never>;
export type PromptInputToolbarProps = Record<never, never>;

export interface PromptInputSubmitSlots {
  default?: (scope: PromptInputSlotScope) => unknown;
}

export interface PromptInputToolbarSlots {
  default?: () => unknown;
}
