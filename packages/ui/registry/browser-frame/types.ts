import type { DeviceFrameBreakpoint, DeviceFramePage } from "../device-frame/types.ts";

export type BrowserFrameControl = "dots" | "reload" | "address" | "viewport" | "rulers" | "open";
export type BrowserFrameViewport = "desktop" | "mobile";

export interface BrowserFrameProps {
  url?: string;
  href?: string;
  loading?: boolean;
  controls?: readonly BrowserFrameControl[];
  viewport?: BrowserFrameViewport;
  defaultViewport?: BrowserFrameViewport;
  rulers?: boolean;
  defaultRulers?: boolean;
  breakpoints?: readonly DeviceFrameBreakpoint[];
  label?: string;
  reloadLabel?: string;
  viewportLabel?: string;
  rulersLabel?: string;
  openLabel?: string;
}

export interface BrowserFrameEmits {
  reload: [];
  "update:viewport": [viewport: BrowserFrameViewport];
  "update:rulers": [rulers: boolean];
}

export interface BrowserFramePage extends DeviceFramePage {
  viewport: BrowserFrameViewport;
}

export interface BrowserFrameSlots {
  default?: (scope: BrowserFramePage) => unknown;
  start?: () => unknown;
  actions?: () => unknown;
  end?: () => unknown;
  "address-leading"?: () => unknown;
  "address-trailing"?: () => unknown;
}

export interface BrowserFrameButtonProps {
  label: string;
  href?: string;
  pressed?: boolean;
  loading?: boolean;
}
