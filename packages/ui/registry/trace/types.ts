export type TraceLineStatus = "running" | "error" | "pending";

export interface TraceSlots {
  default?: () => unknown;
}

export interface TraceLineProps {
  status?: TraceLineStatus;
}

export interface TraceLineSlots {
  default?: () => unknown;
}

export interface TraceIconSlots {
  default?: () => unknown;
}

export interface TraceTitleSlots {
  default?: () => unknown;
}

export interface TraceDescriptionSlots {
  default?: () => unknown;
}

export interface TraceCollapsibleProps {
  open?: boolean;
  defaultOpen?: boolean;
}

export interface TraceCollapsibleEmits {
  "update:open": [open: boolean];
}

export interface TraceCollapsibleSlots {
  default?: () => unknown;
}

export interface TraceCollapsibleTriggerSlots {
  default?: () => unknown;
  icon?: () => unknown;
}

export interface TraceCollapsibleContentSlots {
  default?: () => unknown;
}
