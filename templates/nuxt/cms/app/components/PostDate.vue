<script setup lang="ts">
defineProps<{ date: string }>()
</script>

<template>
  <NuxtTime :datetime="date" locale="en-GB" time-zone="UTC" day="numeric" month="long" year="numeric" class="font-mono text-xs tracking-wide text-muted uppercase" />
</template>
