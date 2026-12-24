<script setup lang="ts">
import "../core/vitehub.css";
import "./marker.css";
import { Fragment, h, useSlots, type VNode } from "vue";
import type { MarkerProps, MarkerSlots } from "./types.ts";

defineOptions({ inheritAttrs: false });
const { variant = "ghost" } = defineProps<MarkerProps>();
defineSlots<MarkerSlots<VNode>>();
const slots = useSlots();
const children = () => h(Fragment, slots.default?.());
</script>

<template>
  <slot name="render" :props="{ ...$attrs, 'data-slot': 'marker', 'data-variant': variant }" :children="children()">
    <div v-bind="$attrs" data-slot="marker" :data-variant="variant">
      <slot />
    </div>
  </slot>
</template>
