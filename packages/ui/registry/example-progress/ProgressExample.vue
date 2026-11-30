<script setup lang="ts">
import { Progress } from "../progress/index.ts";
</script>

<template>
  <div data-slot="example-progress" style="display: flex; flex-direction: column; gap: 0.75rem; max-width: 20rem">
    <Progress :value="0.6" label="Upload cover.png" />
    <Progress :value="null" label="Deploy" />
    <Progress done label="Sync" />
  </div>
</template>
