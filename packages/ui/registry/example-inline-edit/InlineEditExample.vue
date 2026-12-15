<script setup lang="ts">
import { ref } from "vue";
import { InlineEdit } from "../inline-edit/index.ts";

const title = ref("Launch plan");
const summary = ref("Click any text to edit it. Enter saves, Escape puts the old text back.");

async function save(value: string) {
  await new Promise((resolve) => setTimeout(resolve, 400));
  if (value.toLowerCase().includes("fail")) throw new Error("The server refused this title");
}
</script>

<template>
  <div data-slot="example-inline-edit" class="example-inline-edit">
    <InlineEdit
      v-model="title"
      :save="save"
      required
      label="Title"
      class="example-inline-edit-title"
      :validate="(value) => value.length > 60 && 'Keep the title under 60 characters'"
    />
    <InlineEdit
      v-model="summary"
      multiline
      autosave
      label="Summary"
      placeholder="Add a summary"
      class="example-inline-edit-summary"
    />
  </div>
</template>

<style scoped>
.example-inline-edit {
  display: grid;
  gap: 0.75rem;
  max-width: 32rem;
}

.example-inline-edit-title {
  font-size: 1.5rem;
  font-weight: 600;
}

.example-inline-edit-summary {
  color: var(--vh-muted);
}
</style>
