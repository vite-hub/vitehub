export type BubbleAlign = "start" | "end";
export type BubbleVariant = "solid" | "soft" | "outline" | "ghost" | "destructive";
export type BubbleTone = "neutral" | "success" | "warning" | "error" | "info";

export interface BubbleProps {
  align?: BubbleAlign;
  variant?: BubbleVariant;
  tone?: BubbleTone;
}

export interface BubbleSlots {
  default?: () => unknown;
}

export interface BubbleContentSlots {
  default?: () => unknown;
  render?: (scope: { props: Record<string, unknown>; children: () => unknown }) => unknown;
}

export interface BubbleReactionsProps {
  align?: BubbleAlign;
  side?: "top" | "bottom";
}

export interface BubbleReactionsSlots {
  default?: () => unknown;
}
