export interface WorkbenchSurface<Icon = unknown> {
  id: string;
  label: string;
  icon: Icon;
  shortcut?: string;
  pinned?: boolean;
  mainOnly?: boolean;
}

export type WorkbenchPlace
  = | { kind: "column"; column?: number; index?: number }
    | { kind: "split"; column?: number; before?: boolean }
    | { kind: "panel"; index?: number }
    | { kind: "window"; x?: number; y?: number };

export type WorkbenchLocation = { kind: "column"; column: number } | { kind: "panel" } | { kind: "window" } | null;

export interface WorkbenchProps<Icon = unknown> {
  surfaces?: WorkbenchSurface<Icon>[];
  home?: string;
  storageKey?: string;
  surface?: string | null;
  defaultSurface?: string | null;
  panelOpen?: boolean;
  defaultPanelOpen?: boolean;
  defaultWidth?: number;
  minWidth?: number;
  mainMinWidth?: number;
  keepMounted?: boolean;
  floatingToggle?: boolean;
  floatable?: boolean;
  panelLabel?: string;
}

export interface WorkbenchEmits {
  "update:surface": [surface: string | null];
  "update:panelOpen": [open: boolean];
}

export interface WorkbenchSlots<Icon = unknown> {
  default?: () => unknown;
  surface?: (props: { surface: WorkbenchSurface<Icon> }) => unknown;
  launcher?: () => unknown;
  "panel-controls"?: () => unknown;
  [slot: `surface-${string}`]: ((props: { surface: WorkbenchSurface<Icon> }) => unknown) | undefined;
}

export interface WorkbenchExposed {
  openSurface: (id: string) => void;
  putSurface: (id: string, place: WorkbenchPlace) => boolean;
  locateSurface: (id: string) => WorkbenchLocation;
  closeSurface: (id: string) => void;
  togglePanel: () => void;
  floatSurface: (id: string) => void;
  dockSurface: (id: string) => void;
}
