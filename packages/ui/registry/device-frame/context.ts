import { type ComputedRef, inject, type InjectionKey } from "vue";
import type { DeviceFrameBreakpoint, DeviceFramePreset, DeviceFrameSize } from "./types.ts";

export interface DeviceFrameContext {
  size: ComputedRef<DeviceFrameSize>;
  preset: ComputedRef<DeviceFramePreset | undefined>;
  presets: ComputedRef<readonly DeviceFramePreset[]>;
  breakpoints: ComputedRef<readonly DeviceFrameBreakpoint[]>;
  within: ComputedRef<number | undefined>;
  scale: ComputedRef<number>;
  pick: (id: string) => void;
  rotate: () => void;
  setSize: (width: number, height: number) => void;
  update: (next: Partial<DeviceFrameSize>) => void;
}

export const deviceFrameKey: InjectionKey<DeviceFrameContext> = Symbol("DeviceFrame");

export function useDeviceFrame(): DeviceFrameContext | undefined {
  return inject(deviceFrameKey, undefined);
}
