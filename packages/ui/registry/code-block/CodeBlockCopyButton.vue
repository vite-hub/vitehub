<script setup lang="ts">
import CopyButton from "../copy-button/CopyButton.vue";
import type { CodeBlockCopyButtonProps, CodeBlockCopyButtonSlots } from "./types.ts";

defineOptions({ name: "CodeBlockCopyButton" });
const props = withDefaults(defineProps<CodeBlockCopyButtonProps>(), { copyLabel: "Copy", copiedLabel: "Copied", failedLabel: "Copy failed", variant: "ghost", size: "xs", duration: 2_000 });
defineSlots<CodeBlockCopyButtonSlots>();
</script>

<template>
  <CopyButton v-bind="props">
    <template v-for="(_, name) in $slots" #[name]><slot :name="name" /></template>
  </CopyButton>
</template>
