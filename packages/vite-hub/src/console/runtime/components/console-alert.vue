<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed } from "vue";

import ConsoleActionButton, { type ConsoleAction } from "./console-action-button.vue";
import Icon from "./console-icon.vue";

/**
 * A notice inside a page or a panel: an icon, a title, a description and actions. `description` and `actions` also come
 * as slots. `actions` are plain button objects; they show under the text, or at the end with `orientation:
 * "horizontal"`. `close` adds a close button that emits `update:open` with `false`. `descriptionClass` adds classes to
 * the description. The look is the one the Console theme gave Nuxt UI's `UAlert`.
 */
export interface ConsoleAlertProps {
  title?: string;
  description?: string;
  icon?: string;
  color?: "neutral" | "success" | "error" | "warning" | "info";
  variant?: "subtle" | "outline";
  orientation?: "vertical" | "horizontal";
  actions?: ConsoleAction[];
  close?: boolean;
  descriptionClass?: string;
}

const props = withDefaults(defineProps<ConsoleAlertProps>(), { color: "neutral", variant: "subtle", orientation: "vertical" });
const emit = defineEmits<{ "update:open": [open: boolean] }>();
const slots = defineSlots<{ title?(): unknown; description?(): unknown; actions?(): unknown }>();

const tones = {
  subtle: {
    neutral: "text-highlighted bg-elevated/50 ring ring-inset ring-accented",
    success: "bg-success/10 text-success ring ring-inset ring-success/25",
    error: "bg-error/10 text-error ring ring-inset ring-error/25",
    warning: "bg-warning/10 text-warning ring ring-inset ring-warning/25",
    info: "bg-info/10 text-info ring ring-inset ring-info/25",
  },
  outline: {
    neutral: "text-highlighted bg-default ring ring-inset ring-default",
    success: "text-success ring ring-inset ring-success/25",
    error: "text-error ring ring-inset ring-error/25",
    warning: "text-warning ring ring-inset ring-warning/25",
    info: "text-info ring ring-inset ring-info/25",
  },
};

const hasTitle = computed(() => Boolean(props.title || slots.title));
const hasActions = computed(() => Boolean(props.actions?.length || slots.actions));
const buttons = computed(() => (props.actions ?? []).map(action => ({ size: "xs" as const, ...action })));
</script>

<template>
  <div
    data-slot="root"
    :data-orientation="orientation"
    class="relative flex w-full gap-2 overflow-hidden rounded-lg p-3"
    :class="[tones[variant][color], orientation === 'horizontal' ? 'items-center' : 'items-start']"
  >
    <Icon v-if="icon" :name="icon" data-slot="icon" class="mt-0.5 size-4 shrink-0" />
    <div data-slot="wrapper" class="flex min-w-0 flex-1 flex-col">
      <div v-if="hasTitle" data-slot="title" class="text-[13px] font-medium">
        <slot name="title">{{ title }}</slot>
      </div>
      <div v-if="description || slots.description" data-slot="description" class="text-xs leading-5" :class="[hasTitle ? 'mt-1' : undefined, descriptionClass]">
        <slot name="description">{{ description }}</slot>
      </div>
      <div v-if="orientation === 'vertical' && hasActions" data-slot="actions" class="mt-2.5 flex shrink-0 flex-wrap items-start gap-1.5">
        <slot name="actions">
          <ConsoleActionButton v-for="(action, index) in buttons" :key="index" :action="action" />
        </slot>
      </div>
    </div>
    <div v-if="(orientation === 'horizontal' && hasActions) || close" data-slot="actions" class="flex shrink-0 flex-wrap items-center gap-1.5">
      <template v-if="orientation === 'horizontal'">
        <slot name="actions">
          <ConsoleActionButton v-for="(action, index) in buttons" :key="index" :action="action" />
        </slot>
      </template>
      <Button v-if="close" data-variant="link" data-size="sm" data-square class="p-0" aria-label="Close" @click="emit('update:open', false)">
        <Icon name="i-lucide-x" data-slot="leadingIcon" />
      </Button>
    </div>
  </div>
</template>
