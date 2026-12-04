<script setup lang="ts">
import type { Framework } from "~/utils/framework"

defineOptions({ name: "Framework" })
const props = defineProps<{ name: Framework }>()
const framework = useFramework()
</script>

<template>
  <div v-if="framework === props.name">
    <slot />
  </div>
</template>
