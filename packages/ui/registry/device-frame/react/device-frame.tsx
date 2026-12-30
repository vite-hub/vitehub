"use client";

import "../../core/vitehub.css";
import "../device-frame.css";
import { ChevronDown, Laptop, Monitor, PanelsTopLeft, RotateCcwSquare, Smartphone, Tablet, X } from "lucide-react";
import { createContext, useContext, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { ComponentProps, CSSProperties, Ref } from "react";
import type { ReactProps } from "../../core/react/props.ts";
import { renderSlot } from "../../core/react/props.ts";
import { type DeviceFrameEdges, type DeviceFrameGrab, DEVICE_FRAME_HANDLES, draggedSize, frameScale, initialSize, nudgedSize, observeRoom, pickPreset, readStoredSize, ruledSize, rulerMarks, sized, widestBreakpoint, writeStoredSize } from "../core.ts";
import { clampSize, clampZoom, DEVICE_FRAME_BREAKPOINTS, DEVICE_FRAME_PRESETS, SIZE_MAX, SIZE_MIN, ZOOM_MAX, ZOOM_MIN } from "../presets.ts";
import type { DeviceFrameBreakpoint, DeviceFrameEmits, DeviceFrameExposed, DeviceFramePreset, DeviceFrameProps as DeviceFrameContract, DeviceFrameSize, DeviceFrameSlots, DeviceFrameToolbarProps as DeviceFrameToolbarContract, DeviceFrameToolbarSlots } from "../types.ts";

export type DeviceFrameProps = ReactProps<DeviceFrameContract, DeviceFrameEmits, DeviceFrameSlots> & { ref?: Ref<DeviceFrameExposed> };
export type DeviceFrameToolbarProps = ReactProps<DeviceFrameToolbarContract, Record<never, never>, DeviceFrameToolbarSlots>;

interface DeviceFrameContext {
  size: DeviceFrameSize;
  preset: DeviceFramePreset | undefined;
  presets: readonly DeviceFramePreset[];
  breakpoints: readonly DeviceFrameBreakpoint[];
  within: number | undefined;
  scale: number;
  pick: (id: string) => void;
  rotate: () => void;
  setSize: (width: number, height: number) => void;
  update: (next: Partial<DeviceFrameSize>) => void;
}

const Context = createContext<DeviceFrameContext | undefined>(undefined);
const icons = new Map([["phone", Smartphone], ["tablet", Tablet], ["laptop", Laptop], ["desktop", Monitor]]);
function at(offset: number): CSSProperties & { "--vh-device-frame-ruler-at": string } {
  return { "--vh-device-frame-ruler-at": `${offset}px` };
}

export function DeviceFrame({ value, defaultValue, storageKey, presets = DEVICE_FRAME_PRESETS, breakpoints = DEVICE_FRAME_BREAKPOINTS, disabled, rulers, insetBottom = 16, onValueChange, toolbar, children, ref }: DeviceFrameProps) {
  const [first] = useState(presets);
  const [local, setLocal] = useState(() => initialSize(first, defaultValue));
  const [room, setRoom] = useState({ width: 0, height: 0 });
  const [held, setHeld] = useState<number | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const start = useRef<DeviceFrameGrab>(undefined);
  const dragFrame = useRef(0);
  const pendingDrag = useRef<{ event: PointerEvent; edges: DeviceFrameEdges } | undefined>(undefined);
  const dragDirty = useRef(false);
  const dragging = useRef(false);
  const latestLocal = useRef(local);
  latestLocal.current = local;
  const size = value ?? local;
  const on = !disabled && size.on;
  const scale = frameScale(held, size, room);
  const ruled = ruledSize(on, size, scale, room);
  const rulerBreakpoints = breakpoints.filter((band) => band.width <= ruled.width);
  const latest = useRef({ size, scale, presets, value, storageKey, onValueChange });
  latest.current = { size, scale, presets, value, storageKey, onValueChange };

  function update(next: Partial<DeviceFrameSize>, persist = true) {
    const merged = { ...latest.current.size, ...next };
    if (latest.current.value === undefined) {
      latestLocal.current = merged;
      setLocal(merged);
      if (persist) writeStoredSize(latest.current.storageKey, merged);
    }
    latest.current.onValueChange?.(merged);
  }
  const setSize = (width: number, height: number) => update(sized(presets, width, height));
  const rotate = () => update({ width: size.height, height: size.width });
  function pick(id: string) {
    const next = pickPreset(presets, size, id);
    if (next) update(next);
  }

  useEffect(() => {
    setLocal(initialSize(first, readStoredSize(storageKey) ?? defaultValue));
  }, [storageKey]);
  useEffect(() => (stage.current ? observeRoom(stage.current, setRoom) : undefined), []);
  useEffect(() => () => {
    cancelAnimationFrame(dragFrame.current);
    dragFrame.current = 0;
    pendingDrag.current = undefined;
  }, []);
  useImperativeHandle(ref, () => ({ rotate, fit: () => update({ zoom: null }) }));

  function applyDrag(event: PointerEvent, edges: DeviceFrameEdges) {
    if (!start.current) return;
    const { size: currentSize, scale: currentScale, presets: currentPresets } = latest.current;
    const next = draggedSize(start.current, event, edges, currentScale, currentSize);
    if (next.width === currentSize.width && next.height === currentSize.height) return;
    dragDirty.current = true;
    update(sized(currentPresets, next.width, next.height), false);
  }
  function drag(event: React.PointerEvent, edges: DeviceFrameEdges) {
    if (!start.current) return;
    pendingDrag.current = { event: event.nativeEvent, edges };
    dragFrame.current ||= requestAnimationFrame(() => {
      dragFrame.current = 0;
      const pending = pendingDrag.current;
      pendingDrag.current = undefined;
      if (pending) applyDrag(pending.event, pending.edges);
    });
  }
  function release() {
    if (!dragging.current) return;
    dragging.current = false;
    if (dragFrame.current) {
      cancelAnimationFrame(dragFrame.current);
      dragFrame.current = 0;
    }
    const pending = pendingDrag.current;
    pendingDrag.current = undefined;
    if (pending) applyDrag(pending.event, pending.edges);
    const shouldPersist = dragDirty.current;
    dragDirty.current = false;
    start.current = undefined;
    setHeld(null);
    if (shouldPersist && latest.current.value === undefined) writeStoredSize(latest.current.storageKey, latestLocal.current);
  }
  function nudge(event: React.KeyboardEvent, edges: DeviceFrameEdges) {
    const next = nudgedSize(event.nativeEvent, edges, size);
    if (!next) return;
    event.preventDefault();
    setSize(next.width, next.height);
  }

  return (
    <Context value={{ size, preset: presets.find((item) => item.id === size.id), presets, breakpoints, within: widestBreakpoint(breakpoints, size.width), scale, pick, rotate, setSize, update }}>
      <div data-slot="device-frame" data-on={on ? "" : undefined} data-rulers={rulers ? "" : undefined} data-dragging={held === null ? undefined : ""}>
        {on ? (toolbar === undefined ? <DeviceFrameToolbar /> : toolbar) : null}
        <div ref={stage} data-slot="device-frame-stage" style={on ? { paddingBottom: `${insetBottom}px` } : undefined}>
          <div data-slot="device-frame-footprint" style={on ? { width: `${size.width * scale}px`, height: `${size.height * scale}px` } : undefined}>
            <div data-slot="device-frame-page" style={on ? { width: `${size.width}px`, height: `${size.height}px`, transform: `scale(${scale})` } : undefined}>
              {renderSlot(children, ruled)}
            </div>
            {on && held !== null ? <p aria-live="polite" data-slot="device-frame-readout">{`${size.width} × ${size.height}`}</p> : null}
            {rulers
              ? (
                  <>
                    {(["x", "y"] as const).map((axis) => (
                      <div key={axis} aria-hidden="true" data-axis={axis} data-slot="device-frame-ruler">
                        {rulerMarks(axis === "x" ? ruled.width : ruled.height, ruled.scale).map((mark) => <span key={mark} data-slot="device-frame-ruler-mark" style={at(mark * ruled.scale)}>{mark}</span>)}
                        {axis === "x" ? rulerBreakpoints.map((band) => <span key={band.width} data-within={band === rulerBreakpoints.at(-1) ? "" : undefined} data-slot="device-frame-ruler-breakpoint" style={at(band.width * ruled.scale)} />) : null}
                      </div>
                    ))}
                    <p data-slot="device-frame-ruler-readout">{`${ruled.width} × ${ruled.height}`}</p>
                  </>
                )
              : null}
            {on
              ? DEVICE_FRAME_HANDLES.map((handle) => (
                  <div
                    key={handle.edge}
                    aria-label={handle.label}
                    aria-orientation={handle.edge === "y" ? "horizontal" : "vertical"}
                    aria-valuemax={SIZE_MAX}
                    aria-valuemin={SIZE_MIN}
                    aria-valuenow={handle.edge === "y" ? size.height : size.width}
                    data-edge={handle.edge}
                    data-slot="device-frame-handle"
                    role="separator"
                    tabIndex={0}
                    onKeyDown={(event) => nudge(event, handle.edges)}
                    onLostPointerCapture={release}
                    onPointerCancel={release}
                    onPointerDown={(event) => {
                      event.currentTarget.setPointerCapture(event.pointerId);
                      start.current = { x: event.clientX, y: event.clientY, width: size.width, height: size.height };
                      dragging.current = true;
                      dragDirty.current = false;
                      setHeld(scale);
                    }}
                    onPointerMove={(event) => drag(event, handle.edges)}
                    onPointerUp={release}
                  >
                    {handle.edge === "xy" ? null : <span data-slot="device-frame-grip" />}
                  </div>
                ))
              : null}
          </div>
        </div>
      </div>
    </Context>
  );
}

function NumberField({ value, onCommit, ...rest }: Omit<ComponentProps<"input">, "value"> & { value: number; onCommit: (value: number) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;
  useEffect(() => {
    if (input.current) input.current.value = String(value);
  }, [value]);
  useEffect(() => {
    const element = input.current;
    if (!element) return;
    const commit = () => commitRef.current(element.valueAsNumber);
    element.addEventListener("change", commit);
    return () => element.removeEventListener("change", commit);
  }, []);
  return <input {...rest} ref={input} data-focus-frame="" data-slot="device-frame-number" inputMode="numeric" type="number" defaultValue={value} />;
}

export function DeviceFrameToolbar({ label = "Device", start, end, "device-icon": deviceIcon, "rotate-icon": rotateIcon, "close-icon": closeIcon }: DeviceFrameToolbarProps) {
  const frame = useContext(Context);
  if (!frame) return null;
  const { size } = frame;
  const kind = frame.preset?.kind ?? "custom";
  const Icon = icons.get(kind) ?? PanelsTopLeft;

  return (
    <div aria-label={label} data-slot="device-frame-toolbar" role="toolbar">
      {start}
      <label data-focus-ring="" data-slot="device-frame-select">
        {deviceIcon === undefined ? <Icon aria-hidden="true" data-slot="device-frame-icon" strokeWidth={1.75} /> : renderSlot(deviceIcon, { kind })}
        <span aria-hidden="true" data-slot="device-frame-select-label">{frame.preset?.label ?? "Custom"}</span>
        <select aria-label={label} value={frame.preset ? size.id : "custom"} onChange={(event) => frame.pick(event.target.value)}>
          {frame.presets.map((item) => <option key={item.id} value={item.id}>{`${item.label} · ${item.width} × ${item.height}`}</option>)}
          {frame.preset ? null : <option disabled value="custom">Custom</option>}
        </select>
        <ChevronDown aria-hidden="true" data-slot="device-frame-chevron" strokeWidth={1.75} />
      </label>
      <NumberField
        aria-label="Width"
        max={SIZE_MAX}
        min={SIZE_MIN}
        value={size.width}
        onCommit={(next) => {
          if (Number.isFinite(next)) frame.setSize(clampSize(next), size.height);
        }}
      />
      <span aria-hidden="true" data-slot="device-frame-times">×</span>
      <NumberField
        aria-label="Height"
        max={SIZE_MAX}
        min={SIZE_MIN}
        value={size.height}
        onCommit={(next) => {
          if (Number.isFinite(next)) frame.setSize(size.width, clampSize(next));
        }}
      />
      <button data-slot="device-frame-button" type="button" onClick={frame.rotate}>
        {rotateIcon ?? <RotateCcwSquare aria-hidden="true" data-slot="device-frame-icon" strokeWidth={1.75} />}
        <span>Rotate</span>
      </button>
      {frame.breakpoints.length
        ? (
            <div aria-label="Breakpoints" data-slot="device-frame-breakpoints" role="group">
              {frame.breakpoints.map((band) => (
                <button
                  key={band.width}
                  aria-label={`${band.label}, ${band.width} pixels wide`}
                  aria-pressed={size.width === band.width ? "true" : "false"}
                  data-within={frame.within === band.width ? "" : undefined}
                  data-slot="device-frame-breakpoint"
                  title={band.label}
                  type="button"
                  onClick={() => frame.setSize(band.width, size.height)}
                >
                  {band.width}
                </button>
              ))}
            </div>
          )
        : null}
      <div data-slot="device-frame-end">
        <label data-slot="device-frame-zoom">
          <NumberField
            aria-label="Zoom, in percent"
            max={ZOOM_MAX * 100}
            min={ZOOM_MIN * 100}
            step="10"
            value={Math.round(frame.scale * 100)}
            onCommit={(next) => {
              if (Number.isFinite(next) && next > 0) frame.update({ zoom: clampZoom(next / 100) });
            }}
          />
          <span aria-hidden="true">%</span>
        </label>
        <button aria-pressed={size.zoom === null ? "true" : "false"} data-slot="device-frame-button" type="button" onClick={() => frame.update({ zoom: null })}>Fit</button>
        {end}
        <button aria-label="Leave device mode" data-slot="device-frame-close" title="Leave device mode" type="button" onClick={() => frame.update({ on: false })}>
          {closeIcon ?? <X aria-hidden="true" data-slot="device-frame-icon" strokeWidth={1.75} />}
        </button>
      </div>
    </div>
  );
}
