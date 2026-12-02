<script setup lang="ts">
import { ref } from "vue";
import { MarkdownEditor } from "../markdown-editor/index.ts";

const markdown = ref("# Release notes\n\nSelect text to format it, or type **/** on an empty line to add a block.\n");
</script>

<template>
  <div data-slot="example-markdown-editor" style="display: flex; flex-direction: column; gap: 0.75rem; min-width: 0; max-width: 36rem">
    <MarkdownEditor v-model="markdown" style="border: 1px solid var(--vh-border); border-radius: var(--vh-radius); padding: 0.75rem 1rem 0.75rem 2rem; min-height: 8rem" />
    <pre data-slot="example-markdown-editor-output" style="font-size: 0.75rem; margin: 0; white-space: pre-wrap">{{ markdown }}</pre>
  </div>
</template>
