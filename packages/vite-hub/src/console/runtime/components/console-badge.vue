<script setup lang="ts">
import { computed } from "vue";

/**
 * A small label with a tone, such as a state or a count. The text comes from `label` or the default slot. The look is
 * the one the Console theme gave Nuxt UI's `UBadge`.
 */
export interface ConsoleBadgeProps {
  label?: string | number;
  color?: "neutral" | "primary" | "success" | "error" | "warning" | "info";
  variant?: "subtle" | "outline";
  size?: "sm" | "md";
}

const props = withDefaults(defineProps<ConsoleBadgeProps>(), { color: "neutral", variant: "subtle", size: "md" });

const sizes = {
  sm: "gap-1 rounded-sm px-1.5 py-0.5 text-xs/4",
  md: "text-xs px-2 py-1 gap-1 rounded-md",
};
const tones = {
  subtle: {
    neutral: "ring ring-inset ring-accented text-default bg-elevated",
    primary: "bg-primary/10 text-primary ring ring-inset ring-primary/25",
    success: "bg-success/10 text-success ring ring-inset ring-success/25",
    error: "bg-error/10 text-error ring ring-inset ring-error/25",
    warning: "bg-warning/10 text-warning ring ring-inset ring-warning/25",
    info: "bg-info/10 text-info ring ring-inset ring-info/25",
  },
  outline: {
    neutral: "ring ring-inset ring-accented text-default bg-default",
    primary: "text-primary ring ring-inset ring-primary/50",
    success: "text-success ring ring-inset ring-success/50",
    error: "text-error ring ring-inset ring-error/50",
    warning: "text-warning ring ring-inset ring-warning/50",
    info: "text-info ring ring-inset ring-info/50",
  },
};

const look = computed(() => `inline-flex items-center font-medium ${sizes[props.size]} ${tones[props.variant][props.color]}`);
</script>

<template>
  <span data-slot="base" :class="look">
    <slot>
      <span v-if="label !== undefined && label !== ''" data-slot="label" class="truncate">{{ label }}</span>
    </slot>
  </span>
</template>
