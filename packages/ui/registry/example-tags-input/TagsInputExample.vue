<script setup lang="ts">
import { TagsInput } from "../tags-input/index.ts";
import { ref } from "vue";

const domains = ref(["app.example.com", "www.example.com"]);
</script>

<template>
  <div data-slot="example-tags-input" style="display: flex; flex-direction: column; gap: 0.75rem; max-width: 24rem">
    <TagsInput v-model="domains" placeholder="Add a domain" aria-label="Domains" add-on-paste />
    <TagsInput :default-value="['DEBUG']" size="sm" placeholder="Add a key" aria-label="Keys" />
  </div>
</template>
