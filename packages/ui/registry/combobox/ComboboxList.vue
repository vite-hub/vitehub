<script setup lang="ts">
import { ComboboxList as ComboboxListPart } from "@ui-sdk/vue/combobox";
import type { ComboboxListSlots } from "./types.ts";

defineSlots<ComboboxListSlots>();
</script>

<template>
  <ComboboxListPart><slot /></ComboboxListPart>
</template>
