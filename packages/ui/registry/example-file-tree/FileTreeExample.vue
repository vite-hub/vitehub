<script setup lang="ts">
import { ref } from "vue";
import { FileTree } from "../file-tree/index.ts";

const paths = ["app/app.vue", "app/components/Greeting.vue", "server/api/chat.post.ts", "package.json", "README.md"];
const options = { search: true };
const selected = ref<string | undefined>("app/components/Greeting.vue");
</script>

<template>
  <div data-slot="example-file-tree" style="display: flex; flex-direction: column; gap: 0.5rem; max-width: 20rem">
    <FileTree v-model:selected-path="selected" :paths="paths" :options="options" />
    <p data-slot="example-file-tree-selection">{{ selected ?? "No file selected" }}</p>
  </div>
</template>
