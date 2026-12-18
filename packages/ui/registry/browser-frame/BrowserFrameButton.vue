<script setup lang="ts">
import { TooltipTrigger } from "@ui-sdk/vue/tooltip";
import { Tooltip } from "../tooltip/index.ts";
import type { BrowserFrameButtonProps } from "./types.ts";

defineOptions({ name: "BrowserFrameButton", inheritAttrs: false });
const { label, href, pressed = undefined, loading = false } = defineProps<BrowserFrameButtonProps>();
defineSlots<{ default?: () => unknown }>();
</script>

<template>
  <Tooltip :label="label">
    <TooltipTrigger>
      <template #render="{ props: part }">
        <a v-if="href" v-bind="{ ...part, ...$attrs, type: undefined }" :aria-label="label" data-slot="browser-frame-button" :href="href" rel="noopener" target="_blank"><slot /></a>
        <button
          v-else
          v-bind="{ ...part, ...$attrs }"
          :aria-busy="loading ? 'true' : undefined"
          :aria-label="label"
          :aria-pressed="pressed === undefined ? undefined : pressed ? 'true' : 'false'"
          data-slot="browser-frame-button"
          :aria-disabled="loading ? 'true' : undefined"
          type="button"
        ><slot /></button>
      </template>
    </TooltipTrigger>
  </Tooltip>
</template>
