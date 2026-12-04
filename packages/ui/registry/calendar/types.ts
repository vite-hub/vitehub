export interface CalendarProps {
  modelValue?: string | null;
  defaultValue?: string | null;
  min?: string;
  max?: string;
  locale?: string;
  weekStartsOn?: number;
  disabled?: boolean;
  readOnly?: boolean;
}

export interface CalendarEmits {
  "update:modelValue": [value: string | null];
}

export interface CalendarSlots {
  default?: () => unknown;
  "previous-icon"?: () => unknown;
  "next-icon"?: () => unknown;
}
