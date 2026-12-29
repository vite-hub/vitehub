<script setup lang="ts">
defineProps<{ name: "vue" | "react" | "svelte" }>()
const framework = inject<ComputedRef<string>>("ui-framework")
</script>

<template>
  <div v-if="framework === name">
    <slot />
  </div>
</template>
