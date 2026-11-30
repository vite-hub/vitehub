<script setup lang="ts">
import { ref } from "vue";
import { FilterSearch } from "../filter-search/index.ts";

const suppliers = ["Acme", "Nordic Parts", "Vakuum AG"];
const text = ref("");
const status = ref<"idle" | "thinking" | "ready" | "error">("idle");
const error = ref<Error>();
const shown = ref<string[]>(suppliers);
let timer: ReturnType<typeof setTimeout> | undefined;

const choices = {
  text,
  status,
  error,
  abort: () => {
    clearTimeout(timer);
    status.value = "idle";
  },
  clear: () => {
    clearTimeout(timer);
    text.value = "";
    error.value = undefined;
    status.value = "idle";
    shown.value = suppliers;
  },
  submit: () => {
    status.value = "thinking";
    timer = setTimeout(() => {
      if (/error/i.test(text.value)) {
        error.value = new Error("The gateway timed out. Try again.");
        status.value = "error";
        return;
      }
      const [, rest = ""] = text.value.split(/except/i);
      shown.value = suppliers.filter((name) => !rest.toLowerCase().includes(name.slice(0, 3).toLowerCase()));
      status.value = "ready";
    }, 800);
  },
};
</script>

<template>
  <div data-slot="example-filter-search" style="display: flex; flex-direction: column; gap: 0.75rem; max-width: 28rem">
    <FilterSearch :choices="choices" label="Filter suppliers" placeholder="Try: suppliers except vak" />
    <output data-slot="example-filter-search-shown" style="font-size: 0.875rem">{{ shown.join(", ") }}</output>
  </div>
</template>
