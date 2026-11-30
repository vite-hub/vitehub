<script setup lang="ts">
import { ref } from "vue";
import { DropField } from "../drop-field/index.ts";

const names = ref<string[]>([]);
</script>

<template>
  <div data-slot="example-drop-field" style="display: flex; flex-direction: column; gap: 0.5rem; max-width: 24rem">
    <DropField accept="image/*" multiple @select="({ files }) => (names = files.map(file => file.name))" />
    <p data-slot="example-drop-field-files" style="margin: 0; font-size: 0.75rem">{{ names.length ? names.join(", ") : "No files yet" }}</p>
  </div>
</template>
