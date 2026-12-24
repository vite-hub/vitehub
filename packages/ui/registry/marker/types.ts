export type MarkerVariant = "ghost" | "outline";

export interface MarkerProps {
  variant?: MarkerVariant;
}

export interface MarkerSlots<Children = unknown> {
  default?: () => unknown;
  render?: (props: { props: Record<string, unknown>; children: Children }) => unknown;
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
