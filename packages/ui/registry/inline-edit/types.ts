import type { ComputedRef, MaybeRefOrGetter, Ref } from "vue";

export type InlineEditStatus = "idle" | "saving" | "saved" | "invalid" | "error";

export interface UseInlineEditOptions {
  value: MaybeRefOrGetter<string>;
  save?: (value: string) => unknown;
  validate?: (value: string) => string | false | null | undefined;
  autosave?: MaybeRefOrGetter<number | boolean | undefined>;
  trim?: MaybeRefOrGetter<boolean | undefined>;
  required?: MaybeRefOrGetter<boolean | undefined>;
  errorLabel?: MaybeRefOrGetter<string | undefined>;
  onSaved?: (value: string) => void;
  onError?: (error: unknown) => void;
}

export interface UseInlineEditReturn {
  draft: Ref<string>;
  value: Readonly<Ref<string>>;
  status: Readonly<Ref<InlineEditStatus>>;
  error: Readonly<Ref<string | undefined>>;
  dirty: ComputedRef<boolean>;
  commit: () => Promise<boolean>;
  cancel: () => void;
}

export interface InlineEditProps {
  modelValue?: string;
  defaultValue?: string;
  label?: string;
  multiline?: boolean;
  submitOnEnter?: boolean;
  placeholder?: string;
  disabled?: boolean;
  readonly?: boolean;
  maxlength?: number;
  save?: UseInlineEditOptions["save"];
  validate?: UseInlineEditOptions["validate"];
  autosave?: number | boolean;
  keepSpaces?: boolean;
  required?: boolean;
  selectOnFocus?: boolean;
  savingLabel?: string;
  savedLabel?: string;
  errorLabel?: string;
  retryLabel?: string;
}

export interface InlineEditEmits {
  "update:modelValue": [value: string];
  save: [event: { value: string }];
  cancel: [];
  error: [event: { error: unknown }];
}

export interface InlineEditSlotProps {
  status: InlineEditStatus;
  error: string | undefined;
  retry: () => Promise<boolean>;
}

export interface InlineEditSlots {
  status?: (props: InlineEditSlotProps) => unknown;
}

export interface InlineEditExposed {
  focus: () => void;
  commit: () => Promise<boolean>;
  cancel: () => void;
}
