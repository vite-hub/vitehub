export type InlineEditStatus = "idle" | "saving" | "saved" | "invalid" | "error";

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
  save?: (value: string) => unknown;
  validate?: (value: string) => string | false | null | undefined;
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
