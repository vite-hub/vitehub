import type { VNode } from "vue";

export type MarkerVariant = "ghost" | "outline";

export interface MarkerProps {
  variant?: MarkerVariant;
}

export interface MarkerSlots {
  default?: () => unknown;
  render?: (props: { props: Record<string, unknown>; children: VNode }) => unknown;
}

export type MarkerSeparatorProps = Record<never, never>;

export interface MarkerSeparatorSlots {
  default?: () => unknown;
}

export interface MarkerIconSlots {
  default?: () => unknown;
}

export interface MarkerContentSlots {
  default?: () => unknown;
}
