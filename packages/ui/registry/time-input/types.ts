export type TimeInputSize = "xs" | "sm" | "md" | "lg";
export type TimeInputVariant = "outline" | "ghost";
export type TimeInputGranularity = "hour" | "minute" | "second";
export type TimeInputHourCycle = 12 | 24;

export interface TimeInputProps {
  modelValue?: string | null;
  defaultValue?: string | null;
  min?: string;
  max?: string;
  granularity?: TimeInputGranularity;
  hourCycle?: TimeInputHourCycle;
  locale?: string;
  size?: TimeInputSize;
  variant?: TimeInputVariant;
  invalid?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  name?: string;
}

export interface TimeInputEmits {
  "update:modelValue": [value: string | null];
}
