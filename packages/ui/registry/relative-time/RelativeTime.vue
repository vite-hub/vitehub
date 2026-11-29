<script setup lang="ts">
import "../core/vitehub.css";
import "./relative-time.css";
import { useRelativeTime } from "@vite-hub/ui/headless";
import { TooltipTrigger } from "@ui-sdk/vue/tooltip";
import { computed, useAttrs } from "vue";
import { Tooltip } from "../tooltip/index.ts";
import type { RelativeTimeProps } from "./types.ts";

defineOptions({ name: "RelativeTime", inheritAttrs: false });
const { at, threshold = "3w", format = "long", locale = "en", plain = false } = defineProps<RelativeTimeProps>();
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
  <time v-if="!time" v-bind="attrs" :data-slot="slot">{{ String(at) }}</time>
  <time v-else-if="plain" v-bind="attrs" :data-mode="time.mode" :data-slot="slot" :datetime="time.datetime">{{ time.label }}</time>
  <Tooltip v-else :label="tip">
    <TooltipTrigger>
      <template #render="{ props: part, children }">
        <time v-bind="trigger(part)" :data-mode="time.mode" :data-slot="slot" :datetime="time.datetime"><component :is="children" /></time>
      </template>{{ time.label }}</TooltipTrigger>
  </Tooltip>
</template>
