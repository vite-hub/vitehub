import { getContext, setContext } from "svelte";
import type { DeviceFrameBreakpoint, DeviceFramePreset, DeviceFrameSize } from "../types.ts";

export interface DeviceFrameContext {
  readonly size: DeviceFrameSize;
  readonly preset: DeviceFramePreset | undefined;
  readonly presets: readonly DeviceFramePreset[];
  readonly breakpoints: readonly DeviceFrameBreakpoint[];
  readonly within: number | undefined;
  readonly scale: number;
  pick: (id: string) => void;
  rotate: () => void;
  setSize: (width: number, height: number) => void;
  update: (next: Partial<DeviceFrameSize>) => void;
}

const key = Symbol("vitehub-device-frame");

export function setDeviceFrame(context: DeviceFrameContext): void {
  setContext(key, context);
}

export function useDeviceFrame(): DeviceFrameContext | undefined {
  return getContext(key);
}
