<script setup lang="ts">
const flags = useFlags()
</script>

<template>
  <main>
    <p>New editor: <output id="new-editor">{{ flags.newEditor ?? false }}</output></p>
  </main>
</template>
