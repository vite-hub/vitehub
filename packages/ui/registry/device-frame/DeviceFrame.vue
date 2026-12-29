<script setup lang="ts">
import "../core/vitehub.css";
import "./device-frame.css";
import { computed, onBeforeUnmount, onMounted, provide, ref, useTemplateRef, watch } from "vue";
import { deviceFrameKey } from "./context.ts";
import DeviceFrameToolbar from "./DeviceFrameToolbar.vue";
import { type DeviceFrameEdges, type DeviceFrameGrab, DEVICE_FRAME_HANDLES as handles, draggedSize, frameScale, initialSize, nudgedSize, observeRoom, pickPreset, readStoredSize, ruledSize, rulerMarks, sized, widestBreakpoint, writeStoredSize } from "./core.ts";
import { DEVICE_FRAME_BREAKPOINTS, DEVICE_FRAME_PRESETS, SIZE_MAX, SIZE_MIN } from "./presets.ts";
import type { DeviceFrameEmits, DeviceFrameExposed, DeviceFrameProps, DeviceFrameSize, DeviceFrameSlots } from "./types.ts";

defineOptions({ name: "DeviceFrame" });
const props = withDefaults(defineProps<DeviceFrameProps>(), { insetBottom: 16 });
const emit = defineEmits<DeviceFrameEmits>();
const slots = defineSlots<DeviceFrameSlots>();

const presets = computed(() => props.presets ?? DEVICE_FRAME_PRESETS);
const breakpoints = computed(() => props.breakpoints ?? DEVICE_FRAME_BREAKPOINTS);
const first = presets.value;
const initial = (stored?: DeviceFrameSize) => initialSize(first, stored ?? props.defaultValue);
const local = ref<DeviceFrameSize>(initial());
const size = computed(() => props.modelValue ?? local.value);
function update(next: Partial<DeviceFrameSize>, persist = true) {
  const value = { ...size.value, ...next };
  if (props.modelValue === undefined) {
    local.value = value;
    if (persist) writeStoredSize(props.storageKey, value);
  }
  emit("update:modelValue", value);
}

const on = computed(() => !props.disabled && size.value.on);
const preset = computed(() => presets.value.find((item) => item.id === size.value.id));
const setSize = (width: number, height: number) => update(sized(presets.value, width, height));

function pick(id: string) {
  const next = pickPreset(presets.value, size.value, id);
  if (next) update(next);
}
const rotate = () => update({ width: size.value.height, height: size.value.width });
const within = computed(() => widestBreakpoint(breakpoints.value, size.value.width));

const stage = useTemplateRef<HTMLElement>("stage");
const room = ref({ width: 0, height: 0 });
let stop: (() => void) | undefined;
onMounted(() => {
  local.value = initial(readStoredSize(props.storageKey));
  if (stage.value) stop = observeRoom(stage.value, (next) => { room.value = next; });
});
onBeforeUnmount(() => {
  cancelAnimationFrame(dragFrame);
  dragFrame = 0;
  pendingDrag = undefined;
  stop?.();
});
watch(() => props.storageKey, () => {
  if (props.modelValue === undefined) local.value = initial(readStoredSize(props.storageKey));
});
const held = ref<number | null>(null);
const scale = computed(() => frameScale(held.value, size.value, room.value));

let start: DeviceFrameGrab | undefined;
let dragFrame = 0;
let pendingDrag: { event: PointerEvent; edges: DeviceFrameEdges } | undefined;
let dragDirty = false;
function grab(event: PointerEvent) {
  if (event.currentTarget instanceof Element) event.currentTarget.setPointerCapture(event.pointerId);
  start = { x: event.clientX, y: event.clientY, width: size.value.width, height: size.value.height };
  held.value = scale.value;
  dragDirty = false;
}
function applyDrag(event: PointerEvent, edges: DeviceFrameEdges) {
  if (!start) return;
  const next = draggedSize(start, event, edges, scale.value, size.value);
  if (next.width === size.value.width && next.height === size.value.height) return;
  dragDirty = true;
  update(sized(presets.value, next.width, next.height), false);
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
  if (!start && held.value === null) return;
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
  held.value = null;
  if (shouldPersist && props.modelValue === undefined) writeStoredSize(props.storageKey, local.value);
}
function nudge(event: KeyboardEvent, edges: DeviceFrameEdges) {
  const next = nudgedSize(event, edges, size.value);
  if (!next) return;
  event.preventDefault();
  setSize(next.width, next.height);
}

const ruled = computed(() => ruledSize(on.value, size.value, scale.value, room.value));
const rulerBreakpoints = computed(() => breakpoints.value.filter((band) => band.width <= ruled.value.width));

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
              v-for="mark in rulerMarks(axis === 'x' ? ruled.width : ruled.height, ruled.scale)"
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
            @pointercancel="release"
            @pointerdown="grab"
            @pointermove="drag($event, handle.edges)"
            @pointerup="release"
          >
            <span v-if="handle.edge !== 'xy'" data-slot="device-frame-grip" />
          </div>
        </template>
      </div>
    </div>
  </div>
</template>
