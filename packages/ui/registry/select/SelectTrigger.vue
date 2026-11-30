<script setup lang="ts">
import { ChevronDown } from "@lucide/vue";
import { SelectTrigger as SelectTriggerPart } from "@ui-sdk/vue/select";
import type { SelectTriggerProps, SelectTriggerSlots } from "./types.ts";

const { size = "md", variant = "outline", invalid = false } = defineProps<SelectTriggerProps>();
defineSlots<SelectTriggerSlots>();
</script>

<template>
  <SelectTriggerPart :data-size="size" :data-variant="variant" v-bind="invalid ? { 'aria-invalid': 'true', 'data-invalid': '' } : {}">
    <slot />
    <slot name="icon"><ChevronDown aria-hidden="true" data-slot="select-trigger-icon" /></slot>
  </SelectTriggerPart>
</template>
