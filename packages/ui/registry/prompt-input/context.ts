import type { ChatStatus, FileUIPart } from "ai";
import { type ComputedRef, inject, type InjectionKey, type WritableComputedRef } from "vue";

export interface PromptInputContext {
  text: WritableComputedRef<string>;
  files: ComputedRef<readonly FileUIPart[]>;
  status: ComputedRef<ChatStatus>;
  disabled: ComputedRef<boolean>;
  readonly: ComputedRef<boolean>;
  placeholder: ComputedRef<string | undefined>;
  accept: ComputedRef<string | undefined>;
  single: ComputedRef<boolean>;
  submitLabel: ComputedRef<string | undefined>;
  label: ComputedRef<string>;
  canSubmit: ComputedRef<boolean>;
  preparing: ComputedRef<boolean>;
  takesFiles: ComputedRef<boolean>;
  addAttach: (disabled: () => boolean) => () => void;
  addFiles: (files: FileList | Iterable<File>, onAccepted?: () => void) => Promise<void>;
  removeFile: (index: number) => void;
  requestSubmit: () => void;
  press: () => void;
}

export const promptInputKey: InjectionKey<PromptInputContext> = Symbol("PromptInput");

export function usePromptInput(): PromptInputContext | undefined {
  return inject(promptInputKey, undefined);
}
