<script setup lang="ts">
import { PopoverTrigger as PopoverTriggerPart } from "@ui-sdk/vue/popover";
import type { PopoverTriggerProps, PopoverTriggerSlots } from "./types.ts";

const { disabled = false } = defineProps<PopoverTriggerProps>();
const slots = defineSlots<PopoverTriggerSlots>();
</script>

<template>
  <PopoverTriggerPart :disabled="disabled || undefined">
    <!-- Pass #render to make another element, such as a Button, the trigger. -->
    <template v-if="slots.render" #render="scope"><slot name="render" v-bind="scope" /></template>
    <slot />
  </PopoverTriggerPart>
</template>
