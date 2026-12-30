<script setup lang="ts">
import { DocumentHeader, DocumentHeaderRow } from "../document-header/index.ts";
</script>

<template>
  <div data-slot="example-document-header">
    <DocumentHeader title="Release notes">
      <DocumentHeaderRow label="Author">Ada Lovelace</DocumentHeaderRow>
      <template #more><DocumentHeaderRow label="Slug">release-notes</DocumentHeaderRow></template>
    </DocumentHeader>
  </div>
</template>
