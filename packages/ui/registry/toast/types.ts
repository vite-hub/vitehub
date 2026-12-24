import type { Toaster } from "@ui-sdk/core/toast";

export interface ToasterProps {
  toaster?: Toaster<unknown>;
  side?: "top" | "bottom";
  closeLabel?: string;
}

export interface ToasterSlots {
  default?: () => unknown;
}
