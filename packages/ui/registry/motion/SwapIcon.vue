<script setup lang="ts">
import "./motion.css";
import { swapIcon } from "../../src/motion/helpers/icon.ts";
import { nextTick, ref, useTemplateRef, watch } from "vue";
import type { SwapIconProps, SwapIconSlots } from "./types.ts";

const props = defineProps<SwapIconProps>();
defineSlots<SwapIconSlots>();

const container = useTemplateRef<HTMLElement>("container");
let next = 0;
const icons = ref([{ key: next++, name: props.name, spin: props.spin }]);
watch(() => [props.name, props.spin] as const, async ([name, spin]) => {
  const key = next++;
  icons.value = [...icons.value, { key, name, spin }];
  await nextTick();
  const element = container.value?.querySelector(`[data-icon-key="${key}"]`);
  if (!container.value || !element) return;
  swapIcon(container.value, element, {
    exit: props.exit,
    enter: props.enter,
    onRemove: (old) => {
      const gone = Number(old.getAttribute("data-icon-key"));
      icons.value = icons.value.filter(icon => icon.key !== gone);
    },
  });
});
</script>

<template>
  <span ref="container" data-slot="swap-icon" aria-hidden="true" style="display: inline-flex; flex-shrink: 0">
    <span
      v-for="icon in icons"
      :key="icon.key"
      data-slot="swap-icon-item"
      :data-icon-key="icon.key"
      :data-spin="icon.spin ? '' : undefined"
      style="display: inline-flex"
    >
      <!-- `name` on a slot is the name of the slot, so the props go in as one object. -->
      <slot v-bind="{ name: icon.name, spin: icon.spin }" />
    </span>
  </span>
</template>
