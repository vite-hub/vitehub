<script setup lang="ts">
import { ComboboxEmpty as ComboboxEmptyPart } from "@ui-sdk/vue/combobox";
import type { ComboboxEmptyProps, ComboboxEmptySlots } from "./types.ts";

const { label = "No results" } = defineProps<ComboboxEmptyProps>();
defineSlots<ComboboxEmptySlots>();
</script>

<template>
  <ComboboxEmptyPart><slot>{{ label }}</slot></ComboboxEmptyPart>
</template>
