import type { ChoicesInputSource } from "@vite-hub/ui/headless";

export type FilterSearchSize = "xs" | "sm" | "md" | "lg";

export interface FilterSearchProps {
  choices: ChoicesInputSource;
  label?: string;
  clearLabel?: string;
  placeholder?: string;
  size?: FilterSearchSize;
}

export interface FilterSearchSlots {
  leading?: () => unknown;
  trailing?: () => unknown;
  "loading-icon"?: () => unknown;
  "clear-icon"?: () => unknown;
  error?: (props: { error: Error | undefined }) => unknown;
}
