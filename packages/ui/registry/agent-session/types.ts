export interface AgentSessionSurface<Icon = unknown> {
  id: string;
  label: string;
  icon: Icon;
  shortcut?: string;
}

export type AgentSessionWorkKind = "command" | "edit" | "read" | "search" | "web" | "mcp" | "skill" | "thinking" | "plan" | "tool";

export interface AgentSessionWorkEntry {
  id: string;
  kind: AgentSessionWorkKind;
  label: string;
  preview?: string;
  detail?: string;
  status?: "running" | "error" | "done";
  trailing?: string;
}

export type AgentSessionItem =
  | { type: "user"; id: string; text: string; createdAt?: string }
  | { type: "assistant"; id: string; text: string; createdAt?: string }
  | { type: "work"; id: string; label?: string; entries: AgentSessionWorkEntry[]; defaultOpen?: boolean }
  | { type: "divider"; id: string; label: string };

export interface AgentSessionWorkDetailScope {
  entry: AgentSessionWorkEntry;
}

export interface AgentSessionProps<Icon = unknown> {
  title: string;
  subtitle?: string;
  provider?: string;
  surfaces?: AgentSessionSurface<Icon>[];
  storageKey?: string;
  surface?: string | null;
  defaultSurface?: string | null;
  panelOpen?: boolean;
  defaultPanelOpen?: boolean;
  maximized?: boolean;
  defaultMaximized?: boolean;
  defaultDetailsClosed?: boolean;
  defaultWidth?: number;
}

export interface AgentSessionEmits {
  "update:surface": [surface: string | null];
  "update:panelOpen": [open: boolean];
  "update:maximized": [maximized: boolean];
}

export interface AgentSessionSlots<Icon = unknown> {
  default?: () => unknown;
  heading?: () => unknown;
  actions?: () => unknown;
  details?: () => unknown;
  body?: () => unknown;
  surface?: (props: { surface: AgentSessionSurface<Icon> }) => unknown;
  [slot: `surface-${string}`]: ((props: { surface: AgentSessionSurface<Icon> }) => unknown) | undefined;
}

export interface AgentSessionExposed {
  openSurface: (id: string) => void;
  closeSurface: (id: string) => void;
  togglePanel: () => void;
}

export type AgentSessionTitleProps = Record<never, never>;

export interface AgentSessionTitleSlots {
  default?: () => unknown;
}

export interface AgentSessionDetailsSectionProps {
  title?: string;
}

export interface AgentSessionDetailsSectionSlots {
  default?: () => unknown;
  actions?: () => unknown;
}

export type AgentSessionDetailsRowTone = "neutral" | "success" | "warning" | "error" | "info";

export interface AgentSessionDetailsRowProps {
  label?: string;
  value?: string | number;
  href?: string;
  tone?: AgentSessionDetailsRowTone;
  title?: string;
}

export interface AgentSessionDetailsRowSlots {
  default?: () => unknown;
  icon?: () => unknown;
  value?: () => unknown;
}

export interface AgentSessionWorkGroupProps {
  label?: string;
  entries: AgentSessionWorkEntry[];
  defaultOpen?: boolean;
}

export interface AgentSessionWorkGroupSlots {
  detail?: (props: AgentSessionWorkDetailScope) => unknown;
}

export interface AgentSessionTimelineProps {
  items: AgentSessionItem[];
}

export type AgentSessionTimelineSlots = {
  [Type in AgentSessionItem["type"] as `item-${Type}`]?: (props: { item: Extract<AgentSessionItem, { type: Type }> }) => unknown;
} & {
  "work-detail"?: (props: AgentSessionWorkDetailScope) => unknown;
};
