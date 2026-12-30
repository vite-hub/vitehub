<script setup lang="ts">
import "../core/vitehub.css";
import "./browser-frame.css";
import { ExternalLink, Globe, LoaderCircle, Monitor, RefreshCw, Ruler, Smartphone } from "@lucide/vue";
import { computed, ref } from "vue";
import { DeviceFrame } from "../device-frame/index.ts";
import BrowserFrameButton from "./BrowserFrameButton.vue";
import type { BrowserFrameControl, BrowserFrameEmits, BrowserFrameProps, BrowserFrameSlots, BrowserFrameViewport } from "./types.ts";

defineOptions({ name: "BrowserFrame" });
const {
  url,
  href,
  loading = false,
  controls = ["reload", "address", "viewport", "rulers", "open"],
  viewport: boundViewport,
  defaultViewport = "desktop",
  rulers: boundRulers = undefined,
  defaultRulers = false,
  breakpoints,
  label = "Browser",
  reloadLabel = "Reload",
  viewportLabel = "Viewport",
  rulersLabel = "Rulers",
  openLabel = "Open in a new tab",
} = defineProps<BrowserFrameProps>();
const emit = defineEmits<BrowserFrameEmits>();
defineSlots<BrowserFrameSlots>();
const ownViewport = ref(defaultViewport);
const ownRulers = ref(defaultRulers);
const viewport = computed(() => boundViewport ?? ownViewport.value);
const rulers = computed(() => boundRulers ?? ownRulers.value);

function setViewport(next: BrowserFrameViewport) {
  ownViewport.value = next;
  emit("update:viewport", next);
}

function setRulers(next: boolean) {
  ownRulers.value = next;
  emit("update:rulers", next);
}

const has = (control: BrowserFrameControl) => controls.includes(control);
const viewports = [
  { id: "desktop", label: "Desktop", icon: Monitor },
  { id: "mobile", label: "Mobile", icon: Smartphone },
] as const;
</script>

<template>
  <div data-slot="browser-frame" :data-rulers="rulers ? '' : undefined" :data-viewport="viewport">
    <div v-if="controls.length || $slots.start || $slots.actions || $slots.end" :aria-label="label" data-slot="browser-frame-bar" role="group">
      <span v-if="has('dots')" aria-hidden="true" data-slot="browser-frame-dots"><span /><span /><span /></span>
      <slot name="start" />
      <BrowserFrameButton v-if="has('reload')" :label="reloadLabel" :loading="loading" @click="loading || emit('reload')">
        <LoaderCircle v-if="loading" aria-hidden="true" data-slot="browser-frame-spinner" :stroke-width="1.75" />
        <RefreshCw v-else aria-hidden="true" :stroke-width="1.75" />
      </BrowserFrameButton>
      <div v-if="has('address')" data-slot="browser-frame-address">
        <slot name="address-leading"><Globe aria-hidden="true" data-slot="browser-frame-address-icon" :stroke-width="1.75" /></slot>
        <span data-slot="browser-frame-url" :title="url">{{ url }}</span>
        <slot name="address-trailing" />
      </div>
      <slot name="actions" />
      <div v-if="has('viewport')" :aria-label="viewportLabel" data-slot="browser-frame-viewports" role="group">
        <BrowserFrameButton v-for="item in viewports" :key="item.id" :label="item.label" :pressed="viewport === item.id" @click="setViewport(item.id)">
          <component :is="item.icon" aria-hidden="true" :stroke-width="1.75" />
        </BrowserFrameButton>
      </div>
      <BrowserFrameButton v-if="has('rulers')" :label="rulersLabel" :pressed="rulers" @click="setRulers(!rulers)">
        <Ruler aria-hidden="true" :stroke-width="1.75" />
      </BrowserFrameButton>
      <BrowserFrameButton v-if="has('open') && href" :href="href" :label="openLabel">
        <ExternalLink aria-hidden="true" :stroke-width="1.75" />
      </BrowserFrameButton>
      <slot name="end" />
    </div>
    <DeviceFrame :breakpoints="breakpoints" :default-value="{ on: true }" :disabled="viewport !== 'mobile'" :rulers="rulers">
      <template #toolbar />
      <template #default="page">
        <slot v-bind="page" :viewport="viewport" />
      </template>
    </DeviceFrame>
  </div>
</template>
