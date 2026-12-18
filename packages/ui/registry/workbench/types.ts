import type { Component } from "vue";

export interface WorkbenchSurface {
  id: string;
  label: string;
  icon: Component;
  shortcut?: string;
  pinned?: boolean;
}

export interface WorkbenchProps {
  surfaces?: WorkbenchSurface[];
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

export interface WorkbenchSlots {
  default?: () => unknown;
  surface?: (props: { surface: WorkbenchSurface }) => unknown;
  launcher?: () => unknown;
  "panel-controls"?: () => unknown;
  [slot: `surface-${string}`]: ((props: { surface: WorkbenchSurface }) => unknown) | undefined;
}

export interface WorkbenchExposed {
  openSurface: (id: string) => void;
  closeSurface: (id: string) => void;
  togglePanel: () => void;
  floatSurface: (id: string) => void;
  dockSurface: (id: string) => void;
}
