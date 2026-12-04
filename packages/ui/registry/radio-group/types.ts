export type RadioGroupOrientation = "vertical" | "horizontal";
export type RadioGroupVariant = "ghost" | "outline";

export interface RadioGroupItemData {
  label: string;
  value: string;
  description?: string;
  disabled?: boolean;
}

export type RadioGroupItems = readonly (string | RadioGroupItemData)[];

export interface RadioGroupProps {
  modelValue?: string | null;
  defaultValue?: string | null;
  items?: RadioGroupItems;
  orientation?: RadioGroupOrientation;
  variant?: RadioGroupVariant;
  disabled?: boolean;
  required?: boolean;
  name?: string;
  loop?: boolean;
}

export interface RadioGroupEmits {
  "update:modelValue": [value: string | null];
}

export interface RadioGroupItemProps {
  value: string;
  label?: string;
  description?: string;
  disabled?: boolean;
}

export interface RadioGroupSlots {
  default?: () => unknown;
}

export interface RadioGroupItemSlots {
  default?: () => unknown;
  description?: () => unknown;
}
