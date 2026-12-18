<script setup lang="ts">
import { onMounted, useTemplateRef, watch } from "vue";

import { consoleSidebarLabels } from "../client/sidebar";
import Icon from "./console-icon.vue";
import ConsoleTooltip from "./console-tooltip.vue";

const props = defineProps<{
  label: string;
  icon?: string;
  current?: boolean;
  href?: string;
  badge?: number | string;
  badgeLabel?: string;
  shortcut?: readonly string[];
}>();

defineEmits<{ click: [event: MouseEvent] }>();

const row = useTemplateRef<HTMLElement>("row");
function reveal(): void {
  const element = row.value;
  const list = element?.closest(".vitehub-sidebar__scroll");
  if (!props.current || !element || !list) return;
  const item = element.getBoundingClientRect();
  const box = list.getBoundingClientRect();
  if (item.top < box.top) list.scrollTop -= box.top - item.top;
  else if (item.bottom > box.bottom) list.scrollTop += item.bottom - box.bottom;
}
onMounted(reveal);
watch(() => props.current, reveal, { flush: "post" });
</script>

<template>
  <ConsoleTooltip :text="label" :kbds="shortcut ? [...shortcut] : undefined" side="right" :side-offset="10" :disabled="consoleSidebarLabels">
    <component
      :is="href ? 'a' : 'button'"
      ref="row"
      :type="href ? undefined : 'button'"
      :href="href"
      class="vitehub-sidebar__item"
      data-touch-exact
      :aria-current="current ? 'page' : undefined"
      @click="$emit('click', $event)"
    >
      <span class="vitehub-sidebar__icon" aria-hidden="true">
        <slot name="icon"><Icon v-if="icon" :name="icon" /></slot>
      </span>
      <span class="vitehub-sidebar__label">{{ label }}</span>
      <span v-if="badge !== undefined" class="vitehub-sidebar__badge">{{ badge }}<span v-if="badgeLabel" class="sr-only"> {{ badgeLabel }}</span></span>
      <slot name="trailing" />
    </component>
  </ConsoleTooltip>
</template>
