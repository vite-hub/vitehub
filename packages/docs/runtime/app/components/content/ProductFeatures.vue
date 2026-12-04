<script setup lang="ts">
defineProps<{
  title?: string
}>()
</script>

<template>
  <section class="not-prose py-10">
    <h2 v-if="title" class="mb-6 text-xl font-semibold text-highlighted">{{ title }}</h2>
    <UPageGrid>
      <slot />
    </UPageGrid>
  </section>
</template>
