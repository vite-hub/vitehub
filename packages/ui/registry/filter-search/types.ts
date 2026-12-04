import type { ChoicesInputSource } from "../../src/headless/choices-input.ts";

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
