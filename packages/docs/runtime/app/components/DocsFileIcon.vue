<script setup lang="ts">
import { fileIcon } from "@vite-hub/ui"

const props = defineProps<{ path: string }>()
const icon = () => fileIcon(props.path, "size-4")
</script>

<template>
  <component :is="icon" />
</template>
