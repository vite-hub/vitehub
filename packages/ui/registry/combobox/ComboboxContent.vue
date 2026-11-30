<script setup lang="ts">
import { ComboboxContent as ComboboxContentPart } from "@ui-sdk/vue/combobox";
import type { ComboboxContentProps, ComboboxContentSlots } from "./types.ts";

const { side = "bottom", align = "start", sideOffset = 5, alignOffset = -1 } = defineProps<ComboboxContentProps>();
defineSlots<ComboboxContentSlots>();
</script>

<template>
  <ComboboxContentPart :side="side" :align="align" :side-offset="sideOffset" :align-offset="alignOffset"><slot /></ComboboxContentPart>
</template>
