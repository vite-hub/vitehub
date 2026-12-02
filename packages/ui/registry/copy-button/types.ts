import type { CopyValue } from "./use-copy.ts";

export type CopyButtonVariant = "ghost" | "outline" | "solid";
export type CopyButtonSize = "xs" | "sm" | "md";

export interface CopyButtonProps {
  value: CopyValue;
  label?: string;
  copyLabel?: string;
  copiedLabel?: string;
  failedLabel?: string;
  variant?: CopyButtonVariant;
  size?: CopyButtonSize;
  duration?: number;
  preload?: boolean;
  disabled?: boolean;
}

export interface CopyButtonEmits {
  copy: [];
  error: [];
}

export interface CopyButtonSlots {
  default?: () => unknown;
  icon?: () => unknown;
  "copied-icon"?: () => unknown;
}
