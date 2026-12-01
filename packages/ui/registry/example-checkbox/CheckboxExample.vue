<script setup lang="ts">
import { Checkbox } from "../checkbox/index.ts";
import type { CheckboxValue } from "../checkbox/index.ts";
import { ref } from "vue";

const terms = ref<CheckboxValue>(false);
</script>

<template>
  <div data-slot="example-checkbox" style="display: flex; flex-direction: column; gap: 0.75rem">
    <Checkbox v-model="terms" label="I accept the terms" />
    <Checkbox :default-value="true" label="Run migrations" description="Before the new version takes traffic." />
    <Checkbox default-value="indeterminate" label="All regions" />
    <Checkbox label="Archived" disabled />
  </div>
</template>
