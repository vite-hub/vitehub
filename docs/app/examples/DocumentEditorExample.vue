<script setup lang="ts">
import { DocumentEditor, DocumentHeaderRow } from "@vite-hub/ui";
import { MarkdownEditor } from "@vite-hub/ui/markdown-editor";
import { ref } from "vue";

const author = ref("Ada Lovelace");
const slug = ref("welcome-to-the-blog");
const markdown = ref("We write here about what we ship.\n\nSelect text to format it, or type / to add a block.\n");
</script>

<template>
  <DocumentEditor v-model="markdown" title="Welcome to the blog" source-toggle class="w-full max-w-xl">
    <template #actions>
      <button type="button" class="rounded-md bg-inverted px-2.5 py-1 text-sm text-inverted">Publish</button>
    </template>
    <template #properties>
      <DocumentHeaderRow label="Author" control="document-example-author">
        <input id="document-example-author" v-model="author" class="w-full bg-transparent text-sm">
      </DocumentHeaderRow>
    </template>
    <template #more>
      <DocumentHeaderRow label="Slug" control="document-example-slug">
        <input id="document-example-slug" v-model="slug" class="w-full bg-transparent text-sm">
      </DocumentHeaderRow>
    </template>
    <ClientOnly>
      <MarkdownEditor v-model="markdown" class="min-h-40" />
    </ClientOnly>
  </DocumentEditor>
</template>
