export type EmptySize = "xs" | "sm" | "md";
export type EmptyVariant = "ghost" | "outline";

export interface EmptyProps {
  title?: string;
  description?: string;
  tone?: "neutral" | "error";
  size?: EmptySize;
  variant?: EmptyVariant;
}

export interface EmptySlots {
  icon?: () => unknown;
  actions?: () => unknown;
  default?: () => unknown;
}

export interface EmptyHeaderSlots {
  default?: () => unknown;
}

export interface EmptyMediaSlots {
  default?: () => unknown;
}

export interface EmptyTitleSlots {
  default?: () => unknown;
}

export interface EmptyDescriptionSlots {
  default?: () => unknown;
}

export interface EmptyContentSlots {
  default?: () => unknown;
}
