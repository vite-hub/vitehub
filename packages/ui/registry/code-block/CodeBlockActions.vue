<script setup lang="ts">
defineOptions({ name: "CodeBlockActions" });
defineSlots<{ default?: () => unknown }>();
</script>

<template>
  <div data-slot="code-block-actions"><slot /></div>
</template>
