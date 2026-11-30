export type NumberInputSize = "xs" | "sm" | "md" | "lg";

export interface NumberInputProps {
  modelValue?: number | null;
  defaultValue?: number | null;
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  size?: NumberInputSize;
  invalid?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  name?: string;
  incrementLabel?: string;
  decrementLabel?: string;
}

export interface NumberInputEmits {
  "update:modelValue": [value: number | null];
}

export interface NumberInputSlots {
  "decrement-icon"?: () => unknown;
  "increment-icon"?: () => unknown;
}
