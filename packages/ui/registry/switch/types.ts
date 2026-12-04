export type SwitchSize = "xs" | "sm" | "md";

export interface SwitchProps {
  modelValue?: boolean;
  defaultValue?: boolean;
  label?: string;
  size?: SwitchSize;
  disabled?: boolean;
  required?: boolean;
  name?: string;
  value?: string;
}

export interface SwitchEmits {
  "update:modelValue": [value: boolean];
}

export interface SwitchSlots {
  default?: () => unknown;
}
