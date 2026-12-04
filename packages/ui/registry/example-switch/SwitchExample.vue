<script setup lang="ts">
import { Switch } from "../switch/index.ts";
import { ref } from "vue";

const previews = ref(true);
</script>

<template>
  <div data-slot="example-switch" style="display: flex; flex-direction: column; gap: 0.75rem">
    <Switch v-model="previews" label="Preview deployments" />
    <Switch size="sm" label="Email me on failure" />
    <Switch :default-value="true" label="Locked" disabled />
    <Switch aria-label="Maintenance mode" />
  </div>
</template>
