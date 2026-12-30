<script setup lang="ts">
import { useRelativeTime } from "../../src/headless/relative-time.ts";
import { TooltipTrigger } from "@ui-sdk/vue/tooltip";
import { computed, useAttrs } from "vue";
import Tooltip from "../tooltip/Tooltip.vue";
import type { RelativeTimeProps } from "./types.ts";

defineOptions({ inheritAttrs: false });
const { at, threshold = "3w", format = "long", locale = "en" } = defineProps<Omit<RelativeTimeProps, "plain">>();
const attrs = useAttrs();
const { time, tip } = useRelativeTime(() => ({ at, threshold, format, locale }));
const slot = computed(() => attrs["data-slot"] ?? "relative-time");
const trigger = (part: Record<string, unknown>) => {
  if (!tip.value) return attrs;
  const { type: _type, ...rest } = part;
  return { ...rest, ...attrs };
};
</script>

<template>
  <time v-if="!time" data-slot="relative-time" v-bind="attrs">{{ String(at) }}</time>
  <Tooltip v-else :label="tip">
    <TooltipTrigger>
      <template #render="{ props: part, children }">
        <time v-bind="trigger(part)" :data-mode="time.mode" :data-slot="slot" :datetime="time.datetime"><component :is="children" /></time>
      </template>{{ time.label }}</TooltipTrigger>
  </Tooltip>
</template>
