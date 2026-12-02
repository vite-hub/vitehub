<script setup lang="ts">
import { ChevronDown, Laptop, Monitor, PanelsTopLeft, RotateCcwSquare, Smartphone, Tablet, X } from "@lucide/vue";
import { computed } from "vue";
import { useDeviceFrame } from "./context.ts";
import { clampSize, clampZoom, SIZE_MAX, SIZE_MIN, ZOOM_MAX, ZOOM_MIN } from "./presets.ts";
import type { DeviceFrameToolbarProps, DeviceFrameToolbarSlots } from "./types.ts";

defineOptions({ name: "DeviceFrameToolbar" });
const { label = "Device" } = defineProps<DeviceFrameToolbarProps>();
defineSlots<DeviceFrameToolbarSlots>();

const frame = useDeviceFrame();
const icons = { phone: Smartphone, tablet: Tablet, laptop: Laptop, desktop: Monitor, custom: PanelsTopLeft };
const kind = computed(() => frame?.preset.value?.kind ?? "custom");
const percent = computed(() => Math.round((frame?.scale.value ?? 1) * 100));
const numberValue = (event: Event) => (event.target instanceof HTMLInputElement ? event.target.valueAsNumber : Number.NaN);

function width(event: Event) {
  const value = numberValue(event);
  if (frame && Number.isFinite(value)) frame.setSize(clampSize(value), frame.size.value.height);
}
function height(event: Event) {
  const value = numberValue(event);
  if (frame && Number.isFinite(value)) frame.setSize(frame.size.value.width, clampSize(value));
}
function zoom(event: Event) {
  const value = numberValue(event);
  if (frame && Number.isFinite(value) && value > 0) frame.update({ zoom: clampZoom(value / 100) });
}
function pick(event: Event) {
  if (frame && event.target instanceof HTMLSelectElement) frame.pick(event.target.value);
}
</script>

<template>
  <div v-if="frame" :aria-label="label" data-slot="device-frame-toolbar" role="toolbar">
    <slot name="start" />
    <label data-focus-ring="" data-slot="device-frame-select">
      <slot name="device-icon" :kind="kind">
        <component :is="icons[kind]" aria-hidden="true" data-slot="device-frame-icon" :stroke-width="1.75" />
      </slot>
      <span aria-hidden="true" data-slot="device-frame-select-label">{{ frame.preset.value?.label ?? "Custom" }}</span>
      <select :aria-label="label" :value="frame.preset.value ? frame.size.value.id : 'custom'" @change="pick">
        <option v-for="item in frame.presets.value" :key="item.id" :value="item.id">{{ item.label }} · {{ item.width }} × {{ item.height }}</option>
        <option v-if="!frame.preset.value" disabled value="custom">Custom</option>
      </select>
      <ChevronDown aria-hidden="true" data-slot="device-frame-chevron" :stroke-width="1.75" />
    </label>
    <input
      aria-label="Width"
      data-focus-frame=""
      data-slot="device-frame-number"
      inputmode="numeric"
      :max="SIZE_MAX"
      :min="SIZE_MIN"
      type="number"
      :value="frame.size.value.width"
      @change="width"
    >
    <span aria-hidden="true" data-slot="device-frame-times">×</span>
    <input
      aria-label="Height"
      data-focus-frame=""
      data-slot="device-frame-number"
      inputmode="numeric"
      :max="SIZE_MAX"
      :min="SIZE_MIN"
      type="number"
      :value="frame.size.value.height"
      @change="height"
    >
    <button data-slot="device-frame-button" type="button" @click="frame.rotate">
      <slot name="rotate-icon">
        <RotateCcwSquare aria-hidden="true" data-slot="device-frame-icon" :stroke-width="1.75" />
      </slot>
      <span>Rotate</span>
    </button>
    <div v-if="frame.breakpoints.value.length" aria-label="Breakpoints" data-slot="device-frame-breakpoints" role="group">
      <button
        v-for="band in frame.breakpoints.value"
        :key="band.width"
        :aria-label="`${band.label}, ${band.width} pixels wide`"
        :aria-pressed="frame.size.value.width === band.width ? 'true' : 'false'"
        :data-within="frame.within.value === band.width ? '' : undefined"
        data-slot="device-frame-breakpoint"
        :title="band.label"
        type="button"
        @click="frame.setSize(band.width, frame.size.value.height)"
      >{{ band.width }}</button>
    </div>
    <div data-slot="device-frame-end">
      <label data-slot="device-frame-zoom">
        <input
          aria-label="Zoom, in percent"
          data-focus-frame=""
          data-slot="device-frame-number"
          inputmode="numeric"
          :max="ZOOM_MAX * 100"
          :min="ZOOM_MIN * 100"
          step="10"
          type="number"
          :value="percent"
          @change="zoom"
        >
        <span aria-hidden="true">%</span>
      </label>
      <button :aria-pressed="frame.size.value.zoom === null ? 'true' : 'false'" data-slot="device-frame-button" type="button" @click="frame.update({ zoom: null })">Fit</button>
      <slot name="end" />
      <button aria-label="Leave device mode" data-slot="device-frame-close" title="Leave device mode" type="button" @click="frame.update({ on: false })">
        <slot name="close-icon">
          <X aria-hidden="true" data-slot="device-frame-icon" :stroke-width="1.75" />
        </slot>
      </button>
    </div>
  </div>
</template>
