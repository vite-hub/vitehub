<script setup lang="ts">
import { Check } from "@lucide/vue";
import { ComboboxItem as ComboboxItemPart, ComboboxItemIndicator } from "@ui-sdk/vue/combobox";
import type { ComboboxItemProps, ComboboxItemSlots } from "./types.ts";

const { value, label, description, disabled = false } = defineProps<ComboboxItemProps>();
defineSlots<ComboboxItemSlots>();
</script>

<template>
  <ComboboxItemPart :value="value" :label="label ?? value" :disabled="disabled || undefined">
    <span data-slot="combobox-item-label">
      <slot>{{ label ?? value }}</slot>
      <span v-if="description" data-slot="combobox-item-description">{{ description }}</span>
    </span>
    <ComboboxItemIndicator><Check aria-hidden="true" /></ComboboxItemIndicator>
  </ComboboxItemPart>
</template>
