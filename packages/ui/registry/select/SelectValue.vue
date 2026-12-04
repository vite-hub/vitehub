<script setup lang="ts">
import { SelectValue as SelectValuePart } from "@ui-sdk/vue/select";
import type { SelectValueProps } from "./types.ts";

const { placeholder } = defineProps<SelectValueProps>();
</script>

<template>
  <SelectValuePart :placeholder="placeholder" />
</template>
