<script setup lang="ts">
import { Check } from "@lucide/vue";
import { SelectItem as SelectItemPart, SelectItemIndicator } from "@ui-sdk/vue/select";
import type { SelectItemProps, SelectItemSlots } from "./types.ts";

const { value, label, description, disabled = false } = defineProps<SelectItemProps>();
defineSlots<SelectItemSlots>();
</script>

<template>
  <SelectItemPart :value="value" :label="label" :disabled="disabled || undefined">
    <span data-slot="select-item-label">
      <slot>{{ label ?? String(value) }}</slot>
      <span v-if="description" data-slot="select-item-description">{{ description }}</span>
    </span>
    <SelectItemIndicator><Check aria-hidden="true" /></SelectItemIndicator>
  </SelectItemPart>
</template>
