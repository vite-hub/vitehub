<script setup lang="ts">
import { PopoverClose as PopoverClosePart } from "@ui-sdk/vue/popover";
import type { PopoverCloseSlots } from "./types.ts";

const slots = defineSlots<PopoverCloseSlots>();
</script>

<template>
  <PopoverClosePart>
    <template v-if="slots.render" #render="scope"><slot name="render" v-bind="scope" /></template>
    <slot />
  </PopoverClosePart>
</template>
