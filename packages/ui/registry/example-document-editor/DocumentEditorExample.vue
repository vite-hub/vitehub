<script setup lang="ts">
import { ref } from "vue";
import { DocumentEditor } from "../document-editor/index.ts";
import { MarkdownEditor } from "../markdown-editor/index.ts";

const markdown = ref("# Release notes\n\nThe calendar now shows the last day of the month.\n");
</script>

<template>
  <div data-slot="example-document-editor">
    <DocumentEditor v-model="markdown" title="Calendar" source-toggle>
      <MarkdownEditor v-model="markdown" />
    </DocumentEditor>
  </div>
</template>
