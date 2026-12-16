<script setup lang="ts">
import { RollNumber } from "@vite-hub/ui";
import { computed, useId, useTemplateRef } from "vue";
import ConsoleBadge from "./console-badge.vue";

const props = withDefaults(
  defineProps<{
    count?: number | string;
    description?: string;
    focusable?: boolean;
    headingId?: string;
    level?: 2 | 3 | 4;
    title: string;
  }>(),
  { count: undefined, description: undefined, focusable: false, headingId: undefined, level: 2 },
);
defineSlots<{
  actions?: () => unknown;
  default?: () => unknown;
  title?: () => unknown;
}>();
const generatedId = useId();
const id = computed(() => props.headingId ?? generatedId);
const heading = useTemplateRef<HTMLElement>("heading");
defineExpose({
  focus(): void {
    heading.value?.scrollIntoView({ block: "start" });
    heading.value?.focus({ preventScroll: true });
  },
});
</script>

<template>
  <section class="grid min-w-0 content-start gap-3" :aria-labelledby="id">
    <div class="flex min-h-6 flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <div class="min-w-0">
        <component
          :is="`h${props.level}`"
          :id="id"
          ref="heading"
          :tabindex="focusable ? -1 : undefined"
          class="flex min-w-0 scroll-mt-4 items-center gap-2 text-sm font-medium text-highlighted"
        >
          <span class="min-w-0 break-words">{{ title }}</span>
          <ConsoleBadge v-if="count !== undefined" class="tabular-nums"><RollNumber v-if="typeof count === 'number'" :value="count" /><template v-else>{{ count }}</template></ConsoleBadge>
          <slot name="title" />
        </component>
        <p v-if="description" class="mt-0.5 text-xs text-pretty text-muted">{{ description }}</p>
      </div>
      <div v-if="$slots.actions" class="flex max-w-full shrink-0 items-center gap-1">
        <slot name="actions" />
      </div>
    </div>
    <slot />
  </section>
</template>
