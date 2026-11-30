<script setup lang="ts">
import CopyButton from "../copy-button/CopyButton.vue";
import type { PropType } from "vue";
import type { CodeBlockCopyButtonProps, CodeBlockCopyButtonSlots } from "./types.ts";

defineOptions({ name: "CodeBlockCopyButton" });
const props = defineProps({
  value: { type: [String, Function] as PropType<CodeBlockCopyButtonProps["value"]>, required: true },
  label: String,
  copyLabel: { type: String, default: "Copy" },
  copiedLabel: { type: String, default: "Copied" },
  failedLabel: { type: String, default: "Copy failed" },
  variant: { type: String as PropType<CodeBlockCopyButtonProps["variant"]>, default: "ghost" },
  size: { type: String as PropType<CodeBlockCopyButtonProps["size"]>, default: "xs" },
  duration: { type: Number, default: 2_000 },
  preload: Boolean,
  disabled: Boolean,
});
defineSlots<CodeBlockCopyButtonSlots>();
</script>

<template>
  <CopyButton v-bind="props">
    <template v-if="$slots.default" #default><slot /></template>
    <template v-if="$slots.icon" #icon><slot name="icon" /></template>
    <template v-if="$slots['copied-icon']" #copied-icon><slot name="copied-icon" /></template>
  </CopyButton>
</template>
