export type DeviceFrameKind = "phone" | "tablet" | "laptop" | "desktop";

export interface DeviceFramePreset {
  id: string;
  label: string;
  width: number;
  height: number;
  kind?: DeviceFrameKind;
}

export interface DeviceFrameBreakpoint {
  label: string;
  width: number;
}

export interface DeviceFrameSize {
  on: boolean;
  id: string;
  width: number;
  height: number;
  zoom: number | null;
}

export interface DeviceFrameProps {
  modelValue?: DeviceFrameSize;
  defaultValue?: Partial<DeviceFrameSize>;
  storageKey?: string;
  presets?: readonly DeviceFramePreset[];
  breakpoints?: readonly DeviceFrameBreakpoint[];
  disabled?: boolean;
  rulers?: boolean;
  insetBottom?: number;
}

export interface DeviceFrameEmits {
  "update:modelValue": [size: DeviceFrameSize];
}

export interface DeviceFramePage {
  width: number;
  height: number;
  scale: number;
}

export interface DeviceFrameSlots {
  default?: (scope: DeviceFramePage) => unknown;
  toolbar?: () => unknown;
}

export interface DeviceFrameExposed {
  rotate: () => void;
  fit: () => void;
}

export interface DeviceFrameToolbarProps {
  label?: string;
}

export interface DeviceFrameToolbarSlots {
  start?: () => unknown;
  end?: () => unknown;
  "device-icon"?: (scope: { kind: DeviceFrameKind | "custom" }) => unknown;
  "rotate-icon"?: () => unknown;
  "close-icon"?: () => unknown;
}
