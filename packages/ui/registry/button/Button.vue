<script setup lang="ts">
import "../core/vitehub.css";
import "./button.css";
import { LoaderCircle } from "@lucide/vue";
import { Button as ButtonPart } from "@ui-sdk/vue/button";
import { computed, inject } from "vue";
import { buttonLinkKey } from "./link.ts";
import type { ButtonProps, ButtonSlots } from "./types.ts";

const { variant = "outline", size = "md", type = "button", to, external, label, loading = false, disabled = false } = defineProps<ButtonProps>();
defineSlots<ButtonSlots>();
const link = inject(buttonLinkKey, undefined);
const destination = computed(() => to && !disabled && !loading);
</script>

<template>
  <component
    :is="destination ? link ?? 'a' : ButtonPart"
    v-bind="destination ? link ? { to, external } : { href: to } : { type, disabled: disabled || loading }"
    data-slot="button"
    :data-variant="variant"
    :data-size="size"
    :data-loading="loading ? '' : undefined"
    :aria-busy="loading ? 'true' : undefined"
  >
    <LoaderCircle v-if="loading" data-slot="button-spinner" aria-hidden="true" />
    <slot v-else name="icon" />
    <slot>{{ label }}</slot>
    <slot name="trailing" />
  </component>
</template>
