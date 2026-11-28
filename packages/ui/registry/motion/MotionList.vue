<script setup lang="ts">
import { createMotionList, type MotionList } from "@vite-hub/ui/motion";
import { type ComponentPublicInstance, Fragment, h, onBeforeUnmount, onBeforeUpdate, onUpdated, useSlots } from "vue";
import { elementOf } from "./element.ts";
import type { MotionListProps, MotionListSlots } from "./types.ts";

defineOptions({ inheritAttrs: false });
const { origin, target } = defineProps<MotionListProps>();
defineSlots<MotionListSlots>();
const slots = useSlots();

let root: HTMLElement | undefined;
let list: MotionList | undefined;
function setRoot(value: Element | ComponentPublicInstance | null) {
  const next = elementOf(value);
  if (next === root) return;
  list?.destroy();
  root = next;
  list = next ? createMotionList(next) : undefined;
}
onBeforeUpdate(() => list?.measure());
onUpdated(() => list?.play({ origin, target: target?.() }));
onBeforeUnmount(() => {
  list?.destroy();
  list = undefined;
  root = undefined;
});

// The items as one node, so the `#render` slot patches them in this render and the list measures them before and after.
const items = () => h(Fragment, slots.default?.());
</script>

<template>
  <slot name="render" :props="{ ...$attrs, 'data-slot': 'motion-list', ref: setRoot }" :children="items()">
    <div v-bind="$attrs" :ref="setRoot" data-slot="motion-list">
      <slot />
    </div>
  </slot>
</template>
