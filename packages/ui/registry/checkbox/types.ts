export type CheckboxValue = boolean | "indeterminate";

export interface CheckboxProps {
  modelValue?: CheckboxValue;
  defaultValue?: CheckboxValue;
  label?: string;
  description?: string;
  disabled?: boolean;
  required?: boolean;
  name?: string;
  value?: string;
}

export interface CheckboxEmits {
  "update:modelValue": [value: CheckboxValue];
}

export interface CheckboxSlots {
  default?: () => unknown;
  description?: () => unknown;
}
