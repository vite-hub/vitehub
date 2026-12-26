<script lang="ts">
import "../core/vitehub.css";
import "./relative-time.css";
import { defineAsyncComponent, defineComponent, h, type PropType, useAttrs } from "vue";
import { useRelativeTime, type RelativeTimeFormat, type RelativeTimeValue } from "../../src/headless/relative-time.ts";

const RelativeTimeLoading = defineComponent({
  name: "RelativeTimeLoading",
  inheritAttrs: false,
  props: {
    at: { type: [Number, String, Date] as PropType<RelativeTimeValue>, required: true },
    threshold: { type: String, default: "3w" },
    format: { type: String as PropType<RelativeTimeFormat>, default: "long" },
    locale: { type: String, default: "en" },
  },
  setup(props, { attrs }) {
    const { time } = useRelativeTime(() => ({
      at: props.at,
      threshold: props.threshold,
      format: props.format,
      locale: props.locale,
      includeTip: false,
    }));
    return () => {
      const current = time.value;
      if (!current) return h("time", { "data-slot": "relative-time", ...attrs }, String(props.at));
      return h("time", { "data-slot": "relative-time", ...attrs, "data-mode": current.mode, datetime: current.datetime }, current.label);
    };
  },
});

const RelativeTimeTooltip = defineAsyncComponent({
  loader: () => import("./RelativeTimeTooltip.vue"),
  loadingComponent: RelativeTimeLoading,
  delay: 0,
});
</script>

<script setup lang="ts">
import type { RelativeTimeProps } from "./types.ts";

defineOptions({ inheritAttrs: false });
const { at, threshold = "3w", format = "long", locale = "en", plain = false } = defineProps<RelativeTimeProps>();
const attrs = useAttrs();
const { time } = useRelativeTime(() => ({ at, threshold, format, locale, includeTip: false }));
</script>

<template>
  <template v-if="plain">
    <time v-if="!time" data-slot="relative-time" v-bind="attrs">{{ String(at) }}</time>
    <time v-else data-slot="relative-time" v-bind="attrs" :data-mode="time.mode" :datetime="time.datetime">{{ time.label }}</time>
  </template>
  <RelativeTimeTooltip v-else :at :threshold :format :locale v-bind="attrs" />
</template>
