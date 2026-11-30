<script setup lang="ts">
defineOptions({ name: "CodeBlockFooter" });
defineSlots<{ default?: () => unknown }>();
</script>

<template>
  <div data-slot="code-block-footer"><slot /></div>
</template>
