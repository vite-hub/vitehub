<script setup lang="ts">
import { SelectContent as SelectContentPart } from "@ui-sdk/vue/select";
import type { SelectContentProps, SelectContentSlots } from "./types.ts";

const { side = "bottom", align = "start", sideOffset = 4 } = defineProps<SelectContentProps>();
defineSlots<SelectContentSlots>();
</script>

<template>
  <SelectContentPart :side="side" :align="align" :side-offset="sideOffset"><slot /></SelectContentPart>
</template>
