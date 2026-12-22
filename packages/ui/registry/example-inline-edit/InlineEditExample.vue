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
  <div data-slot="example-inline-edit" style="display: grid; gap: 0.75rem; max-width: 32rem">
    <InlineEdit
      v-model="title"
      :save="save"
      required
      label="Title"
      style="font-size: 1.5rem; font-weight: 600"
      :validate="(value) => value.length > 60 && 'Keep the title under 60 characters'"
    />
    <InlineEdit
      v-model="summary"
      multiline
      autosave
      label="Summary"
      placeholder="Add a summary"
      style="color: var(--vh-muted)"
    />
    <InlineEdit model-value="Owned by the parent" label="Owner" @update:model-value="() => {}" />
  </div>
</template>
