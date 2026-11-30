<script setup lang="ts">
import "../core/vitehub.css";
import "./popover.css";
import { Popover as PopoverPart } from "@ui-sdk/vue/popover";
import type { PopoverEmits, PopoverProps, PopoverSlots } from "./types.ts";

const open = defineModel<boolean | undefined>("open", { default: undefined });
const { defaultOpen = false, modal = false } = defineProps<PopoverProps>();
defineEmits<PopoverEmits>();
defineSlots<PopoverSlots>();
</script>

<template>
  <PopoverPart v-model:open="open" :default-open="defaultOpen || undefined" :modal="modal || undefined"><slot /></PopoverPart>
</template>
