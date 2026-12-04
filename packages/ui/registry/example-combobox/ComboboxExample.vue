<script setup lang="ts">
import { Combobox } from "../combobox/index.ts";
import type { ComboboxCreateEvent, ComboboxValue } from "../combobox/index.ts";
import { ref } from "vue";

const owner = ref<ComboboxValue>("maria");
const labels = ref(["bug", "docs", "feature"]);
const selected = ref<ComboboxValue>(["bug"]);
const people = [
  { label: "Maria", value: "maria", description: "Owner" },
  { label: "Kenji", value: "kenji", description: "Member" },
  { label: "Ada", value: "ada", description: "Member" },
];

function create({ query }: ComboboxCreateEvent) {
  labels.value = [...labels.value, query];
  selected.value = [...(Array.isArray(selected.value) ? selected.value : []), query];
}
</script>

<template>
  <div data-slot="example-combobox" style="display: flex; flex-direction: column; gap: 0.75rem; max-width: 20rem">
    <Combobox v-model="owner" :items="people" placeholder="Search people" aria-label="Owner" />
    <Combobox v-model="selected" :items="labels" multiple creatable placeholder="Add a label" aria-label="Labels" @create="create" />
  </div>
</template>
