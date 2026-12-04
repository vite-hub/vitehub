<script setup lang="ts">
import { computed } from "vue";

import type { ConsoleAction } from "./console-action-button.vue";
import ConsoleActionButton from "./console-action-button.vue";
import Icon from "./console-icon.vue";

/**
 * An empty list or pane: an icon in a circle, a title, a description, and buttons. The classes are the ones that Nuxt
 * UI's `UEmpty` drew with the `vitehubTheme` app config, so the Console looks the same. `size` (xs, sm, or none for the
 * largest) sets the icon and text size and the size of the `actions` buttons. `outline` adds a background and a ring;
 * `naked` has none. Attributes such as `class` and `role` go on the root. The `description` slot replaces the
 * description, `actions` replaces the buttons, and `body` replaces the part below the header that holds them.
 */
export interface ConsoleEmptyProps {
  actions?: ConsoleAction[];
  description?: string;
  icon?: string;
  size?: "xs" | "sm";
  title?: string;
  variant?: "outline" | "naked";
}

const props = withDefaults(defineProps<ConsoleEmptyProps>(), { actions: undefined, description: undefined, icon: undefined, size: undefined, title: undefined, variant: "outline" });
const slots = defineSlots<{ actions?(): unknown; body?(): unknown; description?(): unknown }>();

const look = computed(() => props.size
  ? { media: props.size === "xs" ? "size-8 text-base" : "size-9 text-lg", title: "text-sm", description: "text-xs" }
  : { media: "size-10 text-xl", title: "text-base", description: "text-sm" });
</script>

<template>
  <div
    data-slot="empty"
    :data-size="size"
    :data-variant="variant"
    class="relative flex min-w-0 flex-col items-center justify-center gap-3 rounded-lg p-5 sm:p-6 lg:p-8"
    :class="variant === 'outline' && 'bg-default ring ring-default'"
  >
    <div v-if="icon || title || description || slots.description" data-slot="empty-header" class="flex max-w-sm flex-col items-center gap-2 text-center">
      <span v-if="icon" data-slot="empty-media" class="mb-2 inline-flex shrink-0 select-none items-center justify-center rounded-full bg-elevated align-middle" :class="look.media">
        <Icon :name="icon" class="shrink-0 text-muted" />
      </span>
      <h2 v-if="title" data-slot="empty-title" class="text-pretty font-medium text-highlighted" :class="look.title">{{ title }}</h2>
      <div v-if="description || slots.description" data-slot="empty-description" class="text-balance text-center text-muted" :class="look.description">
        <slot name="description">{{ description }}</slot>
      </div>
    </div>
    <div v-if="slots.body || actions?.length || slots.actions" data-slot="empty-body" class="flex max-w-sm flex-col items-center gap-4">
      <slot name="body">
        <div data-slot="empty-content" class="mt-1 flex shrink-0 flex-wrap justify-center gap-2">
          <slot name="actions">
            <ConsoleActionButton v-for="(action, index) in actions" :key="index" :action="{ ...action, size: action.size ?? size }" />
          </slot>
        </div>
      </slot>
    </div>
  </div>
</template>
