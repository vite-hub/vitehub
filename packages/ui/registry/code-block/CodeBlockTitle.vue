<script setup lang="ts">
defineOptions({ name: "CodeBlockTitle" });
defineSlots<{ default?: () => unknown }>();
</script>

<template>
  <div data-slot="code-block-title"><slot /></div>
</template>
