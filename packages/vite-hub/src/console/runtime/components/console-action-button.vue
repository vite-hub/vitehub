<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { computed } from "vue";
import type { RouteLocationRaw } from "vue-router";

import Icon from "./console-icon.vue";

/**
 * One button of a Console state or empty list, from a plain object such as `{ label: "Clear filters", onClick }`. A
 * `to` route opens in the Console; a `to` URL string is a plain link, and with `target` it gets `rel="noopener
 * noreferrer"`. The look comes from the Console button styles (`client/button.css`).
 */
export interface ConsoleAction {
  label: string;
  color?: "neutral" | "primary" | "error";
  disabled?: boolean;
  icon?: string;
  loading?: boolean;
  onClick?: () => unknown;
  size?: "xs" | "sm";
  target?: string;
  to?: RouteLocationRaw;
  trailingIcon?: string;
  variant?: "solid" | "outline" | "soft" | "ghost" | "link";
}

const props = defineProps<{ action: ConsoleAction }>();

const look = computed(() => ({
  "data-variant": props.action.variant ?? "solid",
  "data-color": props.action.color === "neutral" ? undefined : props.action.color,
  "data-size": props.action.size ?? "sm",
}));
const external = computed(() => typeof props.action.to === "string" && (Boolean(props.action.target) || /^[a-z][\w+.-]*:|^\/\//i.test(props.action.to)));
</script>

<template>
  <a
    v-if="external"
    data-slot="button"
    v-bind="look"
    :href="action.to as string"
    :target="action.target"
    rel="noopener noreferrer"
    @click="action.onClick?.()"
  >
    <Icon v-if="action.icon && !action.trailingIcon" :name="action.icon" data-slot="leadingIcon" />
    <span data-slot="label">{{ action.label }}</span>
    <Icon v-if="action.trailingIcon" :name="action.trailingIcon" data-slot="trailingIcon" />
  </a>
  <RouterLink v-else-if="action.to" data-slot="button" v-bind="look" :to="action.to" @click="action.onClick?.()">
    <Icon v-if="action.icon && !action.trailingIcon" :name="action.icon" data-slot="leadingIcon" />
    <span data-slot="label">{{ action.label }}</span>
    <Icon v-if="action.trailingIcon" :name="action.trailingIcon" data-slot="trailingIcon" />
  </RouterLink>
  <Button
    v-else
    v-bind="look"
    :disabled="action.disabled || action.loading"
    :aria-busy="action.loading || undefined"
    @click="action.onClick?.()"
  >
    <Icon v-if="action.loading" name="i-lucide-loader-circle" data-slot="spinner" />
    <Icon v-else-if="action.icon && !action.trailingIcon" :name="action.icon" data-slot="leadingIcon" />
    <span data-slot="label">{{ action.label }}</span>
    <Icon v-if="action.trailingIcon" :name="action.trailingIcon" data-slot="trailingIcon" />
  </Button>
</template>
