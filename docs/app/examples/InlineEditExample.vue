<script setup lang="ts">
const title = ref("Launch plan");
const summary = ref("Click any text to edit it. Enter saves, and Escape puts the old text back.");

async function save(value: string) {
  await new Promise((resolve) => setTimeout(resolve, 400));
  if (value.toLowerCase().includes("fail")) throw new Error("The server refused this title");
}

function validate(value: string) {
  return value.length > 60 && "Keep the title under 60 characters";
}
</script>

<template>
  <div class="grid max-w-lg gap-3">
    <InlineEdit v-model="title" :save="save" :validate="validate" required label="Title" class="text-2xl font-semibold" />
    <InlineEdit v-model="summary" multiline autosave label="Summary" placeholder="Add a summary" class="text-muted" />
  </div>
</template>
