<script setup lang="ts">
import "../core/vitehub.css";
import "./device-frame.css";
import { computed, onBeforeUnmount, onMounted, provide, ref, useTemplateRef, watch } from "vue";
import { deviceFrameKey } from "./context.ts";
import DeviceFrameToolbar from "./DeviceFrameToolbar.vue";
import { clampSize, clampZoom, DEVICE_FRAME_BREAKPOINTS, DEVICE_FRAME_PRESETS, SIZE_MAX, SIZE_MIN, ZOOM_MIN } from "./presets.ts";
import type { DeviceFrameEmits, DeviceFrameExposed, DeviceFrameProps, DeviceFrameSize, DeviceFrameSlots } from "./types.ts";

defineOptions({ name: "DeviceFrame" });
const props = withDefaults(defineProps<DeviceFrameProps>(), { insetBottom: 16 });
const emit = defineEmits<DeviceFrameEmits>();
const slots = defineSlots<DeviceFrameSlots>();

function readStored(key: string | undefined): DeviceFrameSize | undefined {
  if (!key || typeof localStorage === "undefined") return undefined;
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!value || typeof value !== "object") return undefined;
    const { on, id, width, height, zoom } = value as Record<string, unknown>;
    if (typeof width !== "number" || typeof height !== "number" || typeof id !== "string") return undefined;
    return { on: on === true, id, width: clampSize(width), height: clampSize(height), zoom: typeof zoom === "number" ? clampZoom(zoom) : null };
  }
  catch {
    return undefined;
  }
}

const presets = computed(() => props.presets ?? DEVICE_FRAME_PRESETS);
const breakpoints = computed(() => props.breakpoints ?? DEVICE_FRAME_BREAKPOINTS);
const first = presets.value[0] ?? DEVICE_FRAME_PRESETS[0]!;
const initial = (stored?: DeviceFrameSize): DeviceFrameSize => ({
  on: false,
  id: first.id,
  width: first.width,
  height: first.height,
  zoom: null,
  ...(stored ?? props.defaultValue),
});
const local = ref<DeviceFrameSize>(initial());
const size = computed(() => props.modelValue ?? local.value);
function update(next: Partial<DeviceFrameSize>) {
  const value = { ...size.value, ...next };
  if (props.modelValue === undefined) {
    local.value = value;
    if (props.storageKey && typeof localStorage !== "undefined") {
      try {
        localStorage.setItem(props.storageKey, JSON.stringify(value));
      }
      catch {
        // Storage may be disabled or full; keep the frame size in memory.
      }
    }
  }
  emit("update:modelValue", value);
}

const on = computed(() => !props.disabled && size.value.on);
const presetOf = (id: string) => presets.value.find((item) => item.id === id);
const matching = (width: number, height: number) =>
  presets.value.find((item) => (item.width === width && item.height === height) || (item.width === height && item.height === width))?.id ?? "custom";
const preset = computed(() => presetOf(size.value.id));
const setSize = (width: number, height: number) => update({ on: true, width, height, id: matching(width, height) });

function pick(id: string) {
  const next = presetOf(id);
  if (!next) return;
  const current = preset.value;
  const turned = current && size.value.width === current.height && size.value.width !== current.width;
  update(turned ? { id, width: next.height, height: next.width } : { id, width: next.width, height: next.height });
}
const rotate = () => update({ width: size.value.height, height: size.value.width });
const within = computed(() => breakpoints.value.filter((band) => band.width <= size.value.width).at(-1)?.width);

const stage = useTemplateRef<HTMLElement>("stage");
const room = ref({ width: 0, height: 0 });
let observer: ResizeObserver | undefined;
let frame = 0;
onMounted(() => {
  local.value = initial(readStored(props.storageKey));
  if (!stage.value || typeof ResizeObserver === "undefined") return;
  let rect: DOMRectReadOnly | undefined;
  let measured = false;
  observer = new ResizeObserver(([entry]) => {
    rect = entry?.contentRect ?? rect;
    if (!measured && rect) {
      measured = true;
      room.value = { width: rect.width, height: rect.height };
      return;
    }
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      if (rect) room.value = { width: rect.width, height: rect.height };
    });
  });
  observer.observe(stage.value);
});
onBeforeUnmount(() => {
  observer?.disconnect();
  cancelAnimationFrame(frame);
});
watch(() => props.storageKey, () => {
  if (props.modelValue === undefined) local.value = initial(readStored(props.storageKey));
});
const fit = computed(() =>
  room.value.width && room.value.height ? Math.min(1, room.value.width / size.value.width, room.value.height / size.value.height) : 1,
);
const held = ref<number | null>(null);
const scale = computed(() => Math.max(ZOOM_MIN, held.value ?? size.value.zoom ?? fit.value));

let start: { x: number; y: number; width: number; height: number } | undefined;
function grab(event: PointerEvent) {
  if (event.currentTarget instanceof Element) event.currentTarget.setPointerCapture(event.pointerId);
  start = { x: event.clientX, y: event.clientY, width: size.value.width, height: size.value.height };
  held.value = scale.value;
}
function drag(event: PointerEvent, edges: { x?: boolean; y?: boolean }) {
  if (!start) return;
  const s = scale.value;
  setSize(
    edges.x ? clampSize(start.width + (2 * (event.clientX - start.x)) / s) : size.value.width,
    edges.y ? clampSize(start.height + (event.clientY - start.y) / s) : size.value.height,
  );
}
function release() {
  start = undefined;
  held.value = null;
}
function nudge(event: KeyboardEvent, edges: { x?: boolean; y?: boolean }) {
  const step = event.shiftKey ? 50 : 10;
  const dx = edges.x ? (event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0) : 0;
  const dy = edges.y ? (event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0) : 0;
  if (!dx && !dy) return;
  event.preventDefault();
  setSize(clampSize(size.value.width + dx), clampSize(size.value.height + dy));
}

const ruled = computed(() => on.value
  ? { width: size.value.width, height: size.value.height, scale: scale.value }
  : { width: Math.round(room.value.width), height: Math.round(room.value.height), scale: 1 });
const rulerStep = computed(() => (ruled.value.scale < 0.5 ? 500 : 100));
const rulerBreakpoints = computed(() => breakpoints.value.filter((band) => band.width <= ruled.value.width));
const rulerMarks = (length: number) => Array.from({ length: Math.floor(length / rulerStep.value) }, (_, index) => (index + 1) * rulerStep.value);

const handles = [
  { edge: "x", edges: { x: true }, label: "Drag to change the width" },
  { edge: "y", edges: { y: true }, label: "Drag to change the height" },
  { edge: "xy", edges: { x: true, y: true }, label: "Drag to resize" },
] as const;

provide(deviceFrameKey, { size, preset, presets, breakpoints, within, scale, pick, rotate, setSize, update });
defineExpose<DeviceFrameExposed>({ rotate, fit: () => update({ zoom: null }) });
</script>

<template>
  <div data-slot="device-frame" :data-on="on ? '' : undefined" :data-rulers="rulers ? '' : undefined" :data-dragging="held === null ? undefined : ''">
    <template v-if="on">
      <slot v-if="slots.toolbar" name="toolbar" />
      <DeviceFrameToolbar v-else />
    </template>
    <div ref="stage" data-slot="device-frame-stage" :style="on ? { paddingBottom: `${insetBottom}px` } : undefined">
      <div data-slot="device-frame-footprint" :style="on ? { width: `${size.width * scale}px`, height: `${size.height * scale}px` } : undefined">
        <div data-slot="device-frame-page" :style="on ? { width: `${size.width}px`, height: `${size.height}px`, transform: `scale(${scale})` } : undefined">
          <slot v-bind="ruled" />
        </div>
        <p v-if="on && held !== null" aria-live="polite" data-slot="device-frame-readout">{{ size.width }} × {{ size.height }}</p>
        <template v-if="rulers">
          <div
            v-for="axis in (['x', 'y'] as const)"
            :key="axis"
            aria-hidden="true"
            :data-axis="axis"
            data-slot="device-frame-ruler"
          >
            <span
              v-for="mark in rulerMarks(axis === 'x' ? ruled.width : ruled.height)"
              :key="mark"
              data-slot="device-frame-ruler-mark"
              :style="{ '--vh-device-frame-ruler-at': `${mark * ruled.scale}px` }"
            >{{ mark }}</span>
            <template v-if="axis === 'x'">
              <span
                v-for="band in rulerBreakpoints"
                :key="band.width"
                :data-within="band === rulerBreakpoints.at(-1) ? '' : undefined"
                data-slot="device-frame-ruler-breakpoint"
                :style="{ '--vh-device-frame-ruler-at': `${band.width * ruled.scale}px` }"
              />
            </template>
          </div>
          <p data-slot="device-frame-ruler-readout">{{ ruled.width }} × {{ ruled.height }}</p>
        </template>
        <template v-if="on">
          <div
            v-for="handle in handles"
            :key="handle.edge"
            :aria-label="handle.label"
            :aria-orientation="handle.edge === 'y' ? 'horizontal' : 'vertical'"
            :aria-valuemax="SIZE_MAX"
            :aria-valuemin="SIZE_MIN"
            :aria-valuenow="handle.edge === 'y' ? size.height : size.width"
            :data-edge="handle.edge"
            data-slot="device-frame-handle"
            role="separator"
            tabindex="0"
            @keydown="nudge($event, handle.edges)"
            @lostpointercapture="release"
            @pointerdown="grab"
            @pointermove="drag($event, handle.edges)"
          >
            <span v-if="handle.edge !== 'xy'" data-slot="device-frame-grip" />
          </div>
        </template>
      </div>
    </div>
  </div>
</template>
