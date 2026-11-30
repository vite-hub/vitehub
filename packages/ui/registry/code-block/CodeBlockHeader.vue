<script setup lang="ts">
defineOptions({ name: "CodeBlockHeader" });
defineSlots<{ default?: () => unknown }>();
</script>

<template>
  <div data-slot="code-block-header"><slot /></div>
</template>
