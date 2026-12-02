import type { DeviceFrameBreakpoint, DeviceFramePreset } from "./types.ts";

export const DEVICE_FRAME_PRESETS: readonly DeviceFramePreset[] = [
  { id: "iphone", label: "iPhone", kind: "phone", width: 393, height: 852 },
  { id: "ipad", label: "iPad", kind: "tablet", width: 820, height: 1180 },
  { id: "laptop", label: "Laptop", kind: "laptop", width: 1280, height: 800 },
  { id: "desktop", label: "Desktop", kind: "desktop", width: 1920, height: 1080 },
];

export const DEVICE_FRAME_BREAKPOINTS: readonly DeviceFrameBreakpoint[] = [
  { label: "Mobile S", width: 320 },
  { label: "Mobile M", width: 375 },
  { label: "Mobile L", width: 425 },
  { label: "Tablet", width: 768 },
  { label: "Laptop", width: 1024 },
  { label: "Laptop L", width: 1440 },
  { label: "4K", width: 2560 },
];

export const SIZE_MIN = 240;
export const SIZE_MAX = 3840;
export const ZOOM_MIN = 0.1;
export const ZOOM_MAX = 4;
export const clampSize = (value: number) => Math.round(Math.min(SIZE_MAX, Math.max(SIZE_MIN, value)));
export const clampZoom = (value: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value));
