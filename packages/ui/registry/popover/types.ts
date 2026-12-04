export type PopoverSide = "top" | "right" | "bottom" | "left";
export type PopoverAlign = "start" | "center" | "end";

export interface PopoverProps {
  open?: boolean;
  defaultOpen?: boolean;
  modal?: boolean;
}

export interface PopoverEmits {
  "update:open": [open: boolean];
}

export interface PopoverTriggerProps {
  disabled?: boolean;
}

export interface PopoverContentProps {
  side?: PopoverSide;
  align?: PopoverAlign;
  sideOffset?: number;
  collisionPadding?: number;
}

export interface PopoverRenderScope {
  props: Record<string, unknown>;
  children: unknown;
}

export interface PopoverSlots {
  default?: () => unknown;
}

export interface PopoverTriggerSlots {
  default?: () => unknown;
  render?: (scope: PopoverRenderScope) => unknown;
}

export interface PopoverContentSlots {
  default?: () => unknown;
}

export interface PopoverCloseSlots {
  default?: () => unknown;
  render?: (scope: PopoverRenderScope) => unknown;
}
