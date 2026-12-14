<script setup lang="ts">
definePageMeta({ layout: "docs" });

useSeoMeta({
  title: "Templates",
  ogTitle: "Templates",
  description: "Start a ViteHub application from a published GitHub template. Each template links to its source and the first file to open.",
});
</script>

<template>
  <ExampleCatalog
    kind="template"
    title="Templates"
    description="Working ViteHub apps to copy and build on."
  />
</template>
