export type FilterSearchSize = "xs" | "sm" | "md" | "lg";

export interface FilterSearchOptions {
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
