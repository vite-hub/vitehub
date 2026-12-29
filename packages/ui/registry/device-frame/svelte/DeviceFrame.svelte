<script lang="ts">
  import "../../core/vitehub.css";
  import "../device-frame.css";
  import { untrack } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { type DeviceFrameEdges, type DeviceFrameGrab, DEVICE_FRAME_HANDLES, draggedSize, frameScale, initialSize, nudgedSize, observeRoom, pickPreset, readStoredSize, ruledSize, rulerMarks, sized, widestBreakpoint, writeStoredSize } from "../core.ts";
  import { DEVICE_FRAME_BREAKPOINTS, DEVICE_FRAME_PRESETS, SIZE_MAX, SIZE_MIN } from "../presets.ts";
  import type { DeviceFrameEmits, DeviceFrameProps, DeviceFrameSize, DeviceFrameSlots } from "../types.ts";
  import { setDeviceFrame } from "./context.ts";
  import DeviceFrameToolbar from "./DeviceFrameToolbar.svelte";

  let { value = $bindable(), defaultValue, storageKey, presets = DEVICE_FRAME_PRESETS, breakpoints = DEVICE_FRAME_BREAKPOINTS, disabled, rulers, insetBottom = 16, onValueChange, toolbar, children }: SvelteProps<DeviceFrameProps, DeviceFrameEmits, DeviceFrameSlots> = $props();
  const first = untrack(() => presets);
  let local = $state(untrack(() => initialSize(first, defaultValue)));
  let room = $state({ width: 0, height: 0 });
  let held = $state<number | null>(null);
  let stage: HTMLDivElement;
  let start: DeviceFrameGrab | undefined;
  let dragFrame = 0;
  let pendingDrag: { event: PointerEvent; edges: DeviceFrameEdges } | undefined;
  let dragDirty = false;
  const size = $derived(value ?? local);
  const on = $derived(!disabled && size.on);
  const scale = $derived(frameScale(held, size, room));
  const ruled = $derived(ruledSize(on, size, scale, room));
  const rulerBreakpoints = $derived(breakpoints.filter((band) => band.width <= ruled.width));

  function update(next: Partial<DeviceFrameSize>, persist = true) {
    const merged = { ...size, ...next };
    if (value === undefined) {
      local = merged;
      if (persist) writeStoredSize(storageKey, merged);
    }
    else {
      value = merged;
    }
    onValueChange?.(merged);
  }
  const setSize = (width: number, height: number) => update(sized(presets, width, height));
  function pick(id: string) {
    const next = pickPreset(presets, size, id);
    if (next) update(next);
  }

  export function rotate() {
    update({ width: size.height, height: size.width });
  }

  export function fit() {
    update({ zoom: null });
  }

  $effect(() => {
    const stored = readStoredSize(storageKey);
    local = untrack(() => initialSize(first, stored ?? defaultValue));
  });
  $effect(() => observeRoom(stage, (next) => {
    room = next;
  }));
  $effect(() => () => {
    cancelAnimationFrame(dragFrame);
    dragFrame = 0;
    pendingDrag = undefined;
  });

  function applyDrag(event: PointerEvent, edges: DeviceFrameEdges) {
    if (!start) return;
    const next = draggedSize(start, event, edges, scale, size);
    if (next.width === size.width && next.height === size.height) return;
    dragDirty = true;
    update(sized(presets, next.width, next.height), false);
  }
  function drag(event: PointerEvent, edges: DeviceFrameEdges) {
    if (!start) return;
    pendingDrag = { event, edges };
    dragFrame ||= requestAnimationFrame(() => {
      dragFrame = 0;
      const pending = pendingDrag;
      pendingDrag = undefined;
      if (pending) applyDrag(pending.event, pending.edges);
    });
  }
  function release() {
    if (!start && held === null) return;
    if (dragFrame) {
      cancelAnimationFrame(dragFrame);
      dragFrame = 0;
    }
    const pending = pendingDrag;
    pendingDrag = undefined;
    if (pending) applyDrag(pending.event, pending.edges);
    const shouldPersist = dragDirty;
    dragDirty = false;
    start = undefined;
    held = null;
    if (shouldPersist && value === undefined) writeStoredSize(storageKey, local);
  }
  function nudge(event: KeyboardEvent, edges: DeviceFrameEdges) {
    const next = nudgedSize(event, edges, size);
    if (!next) return;
    event.preventDefault();
    setSize(next.width, next.height);
  }

  setDeviceFrame({
    get size() {
      return size;
    },
    get preset() {
      return presets.find((item) => item.id === size.id);
    },
    get presets() {
      return presets;
    },
    get breakpoints() {
      return breakpoints;
    },
    get within() {
      return widestBreakpoint(breakpoints, size.width);
    },
    get scale() {
      return scale;
    },
    pick,
    rotate,
    setSize,
    update,
  });
</script>

<div data-slot="device-frame" data-on={on ? "" : undefined} data-rulers={rulers ? "" : undefined} data-dragging={held === null ? undefined : ""}>
  {#if on}
    {#if toolbar}{@render toolbar()}{:else}<DeviceFrameToolbar />{/if}
  {/if}
  <div bind:this={stage} data-slot="device-frame-stage" style:padding-bottom={on ? `${insetBottom}px` : undefined}>
    <div data-slot="device-frame-footprint" style:width={on ? `${size.width * scale}px` : undefined} style:height={on ? `${size.height * scale}px` : undefined}>
      <div data-slot="device-frame-page" style:width={on ? `${size.width}px` : undefined} style:height={on ? `${size.height}px` : undefined} style:transform={on ? `scale(${scale})` : undefined}>
        {@render children?.(ruled)}
      </div>
      {#if on && held !== null}<p aria-live="polite" data-slot="device-frame-readout">{size.width} × {size.height}</p>{/if}
      {#if rulers}
        {#each ["x", "y"] as const as axis (axis)}
          <div aria-hidden="true" data-axis={axis} data-slot="device-frame-ruler">
            {#each rulerMarks(axis === "x" ? ruled.width : ruled.height, ruled.scale) as mark (mark)}
              <span data-slot="device-frame-ruler-mark" style:--vh-device-frame-ruler-at="{mark * ruled.scale}px">{mark}</span>
            {/each}
            {#if axis === "x"}
              {#each rulerBreakpoints as band (band.width)}
                <span data-within={band === rulerBreakpoints.at(-1) ? "" : undefined} data-slot="device-frame-ruler-breakpoint" style:--vh-device-frame-ruler-at="{band.width * ruled.scale}px"></span>
              {/each}
            {/if}
          </div>
        {/each}
        <p data-slot="device-frame-ruler-readout">{ruled.width} × {ruled.height}</p>
      {/if}
      {#if on}
        {#each DEVICE_FRAME_HANDLES as handle (handle.edge)}
          <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
          <div
            aria-label={handle.label}
            aria-orientation={handle.edge === "y" ? "horizontal" : "vertical"}
            aria-valuemax={SIZE_MAX}
            aria-valuemin={SIZE_MIN}
            aria-valuenow={handle.edge === "y" ? size.height : size.width}
            data-edge={handle.edge}
            data-slot="device-frame-handle"
            role="separator"
            tabindex="0"
            onkeydown={(event) => nudge(event, handle.edges)}
            onlostpointercapture={release}
            onpointercancel={release}
            onpointerdown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              start = { x: event.clientX, y: event.clientY, width: size.width, height: size.height };
              held = scale;
              dragDirty = false;
            }}
            onpointermove={(event) => drag(event, handle.edges)}
            onpointerup={release}
          >
            {#if handle.edge !== "xy"}<span data-slot="device-frame-grip"></span>{/if}
          </div>
        {/each}
      {/if}
    </div>
  </div>
</div>
