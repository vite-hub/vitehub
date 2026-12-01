<script setup lang="ts">
import { RadioGroup } from "../radio-group/index.ts";
import { ref } from "vue";

const plan = ref<string | null>("team");
const plans = [
  { label: "Hobby", value: "hobby", description: "For side projects" },
  { label: "Team", value: "team", description: "For a team that ships daily" },
  { label: "Enterprise", value: "enterprise", description: "Talk to us", disabled: true },
];
</script>

<template>
  <div data-slot="example-radio-group" style="display: flex; flex-direction: column; gap: 1.25rem; max-width: 32rem">
    <RadioGroup v-model="plan" :items="plans" aria-label="Plan" />
    <RadioGroup :items="['Daily', 'Weekly', 'Monthly']" default-value="Weekly" orientation="horizontal" aria-label="Frequency" />
    <RadioGroup :items="plans" default-value="hobby" variant="outline" aria-label="Plan cards" />
  </div>
</template>
