<script setup lang="ts">
import type { HTMLAttributes } from "vue";
import { ChevronDownIcon } from "@lucide/vue";
import { cn } from "@/lib/utils";

defineOptions({ inheritAttrs: false });
const props = defineProps<{ class?: HTMLAttributes["class"] }>();
const model = defineModel<string>();
</script>

<template>
  <div data-slot="native-select" :class="cn('relative w-full', props.class)">
    <select
      v-bind="$attrs"
      v-model="model"
      class="h-8 w-full min-w-0 cursor-pointer appearance-none rounded-md border border-input bg-background ps-2.5 pe-8 text-base text-foreground transition-[border-color,box-shadow] duration-150 outline-none pointer-fine:text-sm focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive motion-reduce:transition-none"
    >
      <slot />
    </select>
    <ChevronDownIcon class="pointer-events-none absolute end-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
  </div>
</template>
