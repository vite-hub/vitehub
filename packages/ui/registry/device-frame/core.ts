import { clampSize, clampZoom, DEVICE_FRAME_PRESETS, ZOOM_MIN } from "./presets.ts";
import type { DeviceFrameBreakpoint, DeviceFramePreset, DeviceFrameSize } from "./types.ts";

export interface DeviceFrameRoom {
  width: number;
  height: number;
}

export interface DeviceFrameEdges {
  x?: boolean;
  y?: boolean;
}

export interface DeviceFrameGrab extends DeviceFrameRoom {
  x: number;
  y: number;
}

export const DEVICE_FRAME_HANDLES = [
  { edge: "x", edges: { x: true }, label: "Drag to change the width" },
  { edge: "y", edges: { y: true }, label: "Drag to change the height" },
  { edge: "xy", edges: { x: true, y: true }, label: "Drag to resize" },
] as const;

export function readStoredSize(key: string | undefined): DeviceFrameSize | undefined {
  try {
    if (!key || typeof localStorage === "undefined") return undefined;
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!value || typeof value !== "object") return undefined;
    const { on, id, width, height, zoom }: Record<string, unknown> = { ...value };
    if (typeof width !== "number" || typeof height !== "number" || typeof id !== "string") return undefined;
    return { on: on === true, id, width: clampSize(width), height: clampSize(height), zoom: typeof zoom === "number" ? clampZoom(zoom) : null };
  }
  catch {
    return undefined;
  }
}

export function writeStoredSize(key: string | undefined, size: DeviceFrameSize): void {
  try {
    if (!key || typeof localStorage === "undefined") return;
    localStorage.setItem(key, JSON.stringify(size));
  }
  catch {
    // Storage may be disabled or full; keep the frame size in memory.
  }
}

export function initialSize(presets: readonly DeviceFramePreset[], start?: Partial<DeviceFrameSize>): DeviceFrameSize {
  const first = presets[0] ?? DEVICE_FRAME_PRESETS[0]!;
  return { on: false, id: first.id, width: first.width, height: first.height, zoom: null, ...start };
}

export function matchingPreset(presets: readonly DeviceFramePreset[], width: number, height: number): string {
  return presets.find((item) => (item.width === width && item.height === height) || (item.width === height && item.height === width))?.id ?? "custom";
}

export function sized(presets: readonly DeviceFramePreset[], width: number, height: number): Partial<DeviceFrameSize> {
  return { on: true, width, height, id: matchingPreset(presets, width, height) };
}

export function pickPreset(presets: readonly DeviceFramePreset[], size: DeviceFrameSize, id: string): Partial<DeviceFrameSize> | undefined {
  const next = presets.find((item) => item.id === id);
  if (!next) return undefined;
  const current = presets.find((item) => item.id === size.id);
  const turned = current && size.width === current.height && size.width !== current.width;
  return turned ? { id, width: next.height, height: next.width } : { id, width: next.width, height: next.height };
}

export function widestBreakpoint(breakpoints: readonly DeviceFrameBreakpoint[], width: number): number | undefined {
  return breakpoints.filter((band) => band.width <= width).at(-1)?.width;
}

export function fitScale(room: DeviceFrameRoom, size: DeviceFrameSize): number {
  return room.width && room.height ? Math.min(1, room.width / size.width, room.height / size.height) : 1;
}

export function frameScale(held: number | null, size: DeviceFrameSize, room: DeviceFrameRoom): number {
  return Math.max(ZOOM_MIN, held ?? size.zoom ?? fitScale(room, size));
}

export function draggedSize(start: DeviceFrameGrab, event: PointerEvent, edges: DeviceFrameEdges, scale: number, size: DeviceFrameSize): DeviceFrameRoom {
  return {
    width: edges.x ? clampSize(start.width + (2 * (event.clientX - start.x)) / scale) : size.width,
    height: edges.y ? clampSize(start.height + (event.clientY - start.y) / scale) : size.height,
  };
}

export function nudgedSize(event: KeyboardEvent, edges: DeviceFrameEdges, size: DeviceFrameSize): DeviceFrameRoom | undefined {
  const step = event.shiftKey ? 50 : 10;
  const dx = edges.x ? (event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0) : 0;
  const dy = edges.y ? (event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0) : 0;
  if (!dx && !dy) return undefined;
  return { width: clampSize(size.width + dx), height: clampSize(size.height + dy) };
}

export function ruledSize(on: boolean, size: DeviceFrameSize, scale: number, room: DeviceFrameRoom): DeviceFrameRoom & { scale: number } {
  return on ? { width: size.width, height: size.height, scale } : { width: Math.round(room.width), height: Math.round(room.height), scale: 1 };
}

export function rulerMarks(length: number, scale: number): number[] {
  const step = scale < 0.5 ? 500 : 100;
  return Array.from({ length: Math.floor(length / step) }, (_, index) => (index + 1) * step);
}

export function observeRoom(stage: Element, onRoom: (room: DeviceFrameRoom) => void): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  let rect: DOMRectReadOnly | undefined;
  let measured = false;
  let frame = 0;
  const observer = new ResizeObserver(([entry]) => {
    rect = entry?.contentRect ?? rect;
    if (!measured && rect) {
      measured = true;
      onRoom({ width: rect.width, height: rect.height });
      return;
    }
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      if (rect) onRoom({ width: rect.width, height: rect.height });
    });
  });
  observer.observe(stage);
  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
  };
}
