<script setup lang="ts">
import { AvatarStack } from "../avatar-stack/index.ts";

const people = [
  { id: "ana", name: "Ana Lopez", color: "#e11d48" },
  { id: "ben", name: "Ben Ito", color: "#2563eb" },
  { id: "cleo", name: "Cleo Diaz", color: "#16a34a" },
  { id: "dev", name: "Dev Rao", color: "#d97706" },
];
</script>

<template>
  <div data-slot="example-avatar-stack" style="display: flex; flex-direction: column; align-items: flex-start; gap: 0.75rem">
    <AvatarStack :people="people" />
    <AvatarStack :people="people" size="sm" variant="outline" />
    <AvatarStack :people="people" size="lg" :max="null" />
  </div>
</template>
