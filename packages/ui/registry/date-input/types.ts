export type DateInputSize = "xs" | "sm" | "md" | "lg";
export type DateInputVariant = "outline" | "ghost";
export type DateInputGranularity = "day" | "hour" | "minute" | "second";
export type DateInputHourCycle = 12 | 24;

export interface DateInputProps {
  modelValue?: string | null;
  defaultValue?: string | null;
  min?: string;
  max?: string;
  granularity?: DateInputGranularity;
  hourCycle?: DateInputHourCycle;
  locale?: string;
  size?: DateInputSize;
  variant?: DateInputVariant;
  invalid?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  name?: string;
}

export interface DateInputEmits {
  "update:modelValue": [value: string | null];
}
