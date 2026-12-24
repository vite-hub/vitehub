<script lang="ts">
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import Laptop from "@lucide/svelte/icons/laptop";
  import Monitor from "@lucide/svelte/icons/monitor";
  import PanelsTopLeft from "@lucide/svelte/icons/panels-top-left";
  import RotateCcwSquare from "@lucide/svelte/icons/rotate-ccw-square";
  import Smartphone from "@lucide/svelte/icons/smartphone";
  import Tablet from "@lucide/svelte/icons/tablet";
  import X from "@lucide/svelte/icons/x";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { clampSize, clampZoom, SIZE_MAX, SIZE_MIN, ZOOM_MAX, ZOOM_MIN } from "../presets.ts";
  import type { DeviceFrameToolbarProps, DeviceFrameToolbarSlots } from "../types.ts";
  import { useDeviceFrame } from "./context.ts";

  let { label = "Device", start, end, "device-icon": deviceIcon, "rotate-icon": rotateIcon, "close-icon": closeIcon }: SvelteProps<DeviceFrameToolbarProps, Record<never, never>, DeviceFrameToolbarSlots> = $props();
  const frame = useDeviceFrame();
  const icons = { phone: Smartphone, tablet: Tablet, laptop: Laptop, desktop: Monitor, custom: PanelsTopLeft };
  const kind = $derived(frame?.preset?.kind ?? "custom");
  const Icon = $derived(icons[kind]);
  const numberValue = (event: Event & { currentTarget: HTMLInputElement }) => event.currentTarget.valueAsNumber;
</script>

{#if frame}
  <div aria-label={label} data-slot="device-frame-toolbar" role="toolbar">
    {@render start?.()}
    <label data-focus-ring="" data-slot="device-frame-select">
      {#if deviceIcon}{@render deviceIcon({ kind })}{:else}<Icon aria-hidden="true" data-slot="device-frame-icon" strokeWidth={1.75} />{/if}
      <span aria-hidden="true" data-slot="device-frame-select-label">{frame.preset?.label ?? "Custom"}</span>
      <select aria-label={label} value={frame.preset ? frame.size.id : "custom"} onchange={(event) => frame.pick(event.currentTarget.value)}>
        {#each frame.presets as item (item.id)}
          <option value={item.id}>{item.label} · {item.width} × {item.height}</option>
        {/each}
        {#if !frame.preset}<option disabled value="custom">Custom</option>{/if}
      </select>
      <ChevronDown aria-hidden="true" data-slot="device-frame-chevron" strokeWidth={1.75} />
    </label>
    <input
      aria-label="Width"
      data-focus-frame=""
      data-slot="device-frame-number"
      inputmode="numeric"
      max={SIZE_MAX}
      min={SIZE_MIN}
      type="number"
      value={frame.size.width}
      onchange={(event) => {
        const next = numberValue(event);
        if (Number.isFinite(next)) frame.setSize(clampSize(next), frame.size.height);
      }}
    />
    <span aria-hidden="true" data-slot="device-frame-times">×</span>
    <input
      aria-label="Height"
      data-focus-frame=""
      data-slot="device-frame-number"
      inputmode="numeric"
      max={SIZE_MAX}
      min={SIZE_MIN}
      type="number"
      value={frame.size.height}
      onchange={(event) => {
        const next = numberValue(event);
        if (Number.isFinite(next)) frame.setSize(frame.size.width, clampSize(next));
      }}
    />
    <button data-slot="device-frame-button" type="button" onclick={frame.rotate}>
      {#if rotateIcon}{@render rotateIcon()}{:else}<RotateCcwSquare aria-hidden="true" data-slot="device-frame-icon" strokeWidth={1.75} />{/if}
      <span>Rotate</span>
    </button>
    {#if frame.breakpoints.length}
      <div aria-label="Breakpoints" data-slot="device-frame-breakpoints" role="group">
        {#each frame.breakpoints as band (band.width)}
          <button
            aria-label="{band.label}, {band.width} pixels wide"
            aria-pressed={frame.size.width === band.width ? "true" : "false"}
            data-within={frame.within === band.width ? "" : undefined}
            data-slot="device-frame-breakpoint"
            title={band.label}
            type="button"
            onclick={() => frame.setSize(band.width, frame.size.height)}
          >{band.width}</button>
        {/each}
      </div>
    {/if}
    <div data-slot="device-frame-end">
      <label data-slot="device-frame-zoom">
        <input
          aria-label="Zoom, in percent"
          data-focus-frame=""
          data-slot="device-frame-number"
          inputmode="numeric"
          max={ZOOM_MAX * 100}
          min={ZOOM_MIN * 100}
          step="10"
          type="number"
          value={Math.round(frame.scale * 100)}
          onchange={(event) => {
            const next = numberValue(event);
            if (Number.isFinite(next) && next > 0) frame.update({ zoom: clampZoom(next / 100) });
          }}
        />
        <span aria-hidden="true">%</span>
      </label>
      <button aria-pressed={frame.size.zoom === null ? "true" : "false"} data-slot="device-frame-button" type="button" onclick={() => frame.update({ zoom: null })}>Fit</button>
      {@render end?.()}
      <button aria-label="Leave device mode" data-slot="device-frame-close" title="Leave device mode" type="button" onclick={() => frame.update({ on: false })}>
        {#if closeIcon}{@render closeIcon()}{:else}<X aria-hidden="true" data-slot="device-frame-icon" strokeWidth={1.75} />{/if}
      </button>
    </div>
  </div>
{/if}
