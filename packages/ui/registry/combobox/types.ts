export type ComboboxSize = "xs" | "sm" | "md" | "lg";
export type ComboboxSide = "top" | "right" | "bottom" | "left";
export type ComboboxAlign = "start" | "center" | "end";
export type ComboboxValue = string | string[] | null;

export interface ComboboxItemData {
  label: string;
  value: string;
  description?: string;
  disabled?: boolean;
}

export type ComboboxItems = readonly (string | ComboboxItemData)[];

export interface ComboboxCreateEvent {
  query: string;
}

export interface ComboboxProps {
  modelValue?: ComboboxValue;
  defaultValue?: ComboboxValue;
  items?: ComboboxItems;
  multiple?: boolean;
  placeholder?: string;
  open?: boolean;
  defaultOpen?: boolean;
  creatable?: boolean;
  createLabel?: string;
  emptyLabel?: string;
  size?: ComboboxSize;
  invalid?: boolean;
  disabled?: boolean;
  required?: boolean;
  name?: string;
}

export interface ComboboxEmits {
  "update:modelValue": [value: ComboboxValue];
  "update:open": [open: boolean];
  create: [event: ComboboxCreateEvent];
}

export interface ComboboxInputProps {
  placeholder?: string;
  size?: ComboboxSize;
  invalid?: boolean;
  removeLabel?: string;
  triggerLabel?: string;
}

export interface ComboboxContentProps {
  side?: ComboboxSide;
  align?: ComboboxAlign;
  sideOffset?: number;
  alignOffset?: number;
}

export interface ComboboxItemProps {
  value: string;
  label?: string;
  description?: string;
  disabled?: boolean;
}

export interface ComboboxEmptyProps {
  label?: string;
}

export interface ComboboxCreateProps {
  label?: string;
  minLength?: number;
}

export interface ComboboxCreateEmits {
  create: [event: ComboboxCreateEvent];
}

export interface ComboboxSlots {
  default?: () => unknown;
}

export interface ComboboxInputSlots {
  icon?: () => unknown;
}

export interface ComboboxContentSlots {
  default?: () => unknown;
}

export interface ComboboxListSlots {
  default?: () => unknown;
}

export interface ComboboxItemSlots {
  default?: () => unknown;
}

export interface ComboboxEmptySlots {
  default?: () => unknown;
}

export interface ComboboxCreateSlots {
  default?: (scope: { query: string }) => unknown;
}
