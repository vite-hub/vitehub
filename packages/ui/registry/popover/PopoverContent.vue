<script setup lang="ts">
import { PopoverContent as PopoverContentPart } from "@ui-sdk/vue/popover";
import type { PopoverContentProps, PopoverContentSlots } from "./types.ts";

const { side = "bottom", align = "center", sideOffset = 8, collisionPadding = 8 } = defineProps<PopoverContentProps>();
defineSlots<PopoverContentSlots>();
</script>

<template>
  <PopoverContentPart :side="side" :align="align" :side-offset="sideOffset" :collision-padding="collisionPadding"><slot /></PopoverContentPart>
</template>
