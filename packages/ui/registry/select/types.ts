export type SelectSize = "xs" | "sm" | "md" | "lg";
export type SelectVariant = "outline" | "ghost";
export type SelectSide = "top" | "right" | "bottom" | "left";
export type SelectAlign = "start" | "center" | "end";
export type SelectItemValue = string | number;

export interface SelectItemData {
  label: string;
  value: SelectItemValue;
  description?: string;
  disabled?: boolean;
}

export type SelectItems = readonly (string | SelectItemData)[];

export interface SelectProps {
  modelValue?: SelectItemValue | null;
  defaultValue?: SelectItemValue | null;
  items?: SelectItems;
  placeholder?: string;
  open?: boolean;
  defaultOpen?: boolean;
  size?: SelectSize;
  variant?: SelectVariant;
  invalid?: boolean;
  disabled?: boolean;
  required?: boolean;
  name?: string;
}

export interface SelectEmits {
  "update:modelValue": [value: SelectItemValue | null];
  "update:open": [open: boolean];
}

export interface SelectTriggerProps {
  size?: SelectSize;
  variant?: SelectVariant;
  invalid?: boolean;
}

export interface SelectValueProps {
  placeholder?: string;
}

export interface SelectContentProps {
  side?: SelectSide;
  align?: SelectAlign;
  sideOffset?: number;
}

export interface SelectItemProps {
  value: SelectItemValue;
  label?: string;
  description?: string;
  disabled?: boolean;
}

export interface SelectSlots {
  default?: () => unknown;
}

export interface SelectTriggerSlots {
  default?: () => unknown;
  icon?: () => unknown;
}

export interface SelectContentSlots {
  default?: () => unknown;
}

export interface SelectItemSlots {
  default?: () => unknown;
}
