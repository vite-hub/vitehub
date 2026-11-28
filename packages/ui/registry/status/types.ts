export type StatusTone = "neutral" | "success" | "warning" | "error" | "info";
export type StatusSize = "sm" | "md";

export interface StatusProps {
  tone?: StatusTone;
  label?: string;
  size?: StatusSize;
  colored?: boolean;
  pulse?: boolean;
}

export interface StatusSlots {
  default?: () => unknown;
}
