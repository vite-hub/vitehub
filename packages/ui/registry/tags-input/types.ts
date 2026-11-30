export type TagsInputSize = "xs" | "sm" | "md" | "lg";
export type TagsInputVariant = "outline" | "ghost";

export interface TagsInputProps {
  modelValue?: string[];
  defaultValue?: string[];
  placeholder?: string;
  delimiter?: string;
  max?: number;
  addOnPaste?: boolean;
  addOnBlur?: boolean;
  removeLabel?: string;
  size?: TagsInputSize;
  variant?: TagsInputVariant;
  invalid?: boolean;
  disabled?: boolean;
  name?: string;
}

export interface TagsInputEmits {
  "update:modelValue": [value: string[]];
}

export interface TagsInputSlots {
  "remove-icon"?: () => unknown;
}
