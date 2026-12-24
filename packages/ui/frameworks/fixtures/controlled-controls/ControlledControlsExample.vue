<script setup lang="ts">
import { ref } from "vue";
import { Calendar } from "../../../registry/calendar/index.ts";
import { Checkbox } from "../../../registry/checkbox/index.ts";
import { Combobox } from "../../../registry/combobox/index.ts";
import { DateInput } from "../../../registry/date-input/index.ts";
import { NumberInput } from "../../../registry/number-input/index.ts";
import { RadioGroup } from "../../../registry/radio-group/index.ts";
import { Select } from "../../../registry/select/index.ts";
import { Switch } from "../../../registry/switch/index.ts";
import { TagsInput } from "../../../registry/tags-input/index.ts";
import { TimeInput } from "../../../registry/time-input/index.ts";

const items = ["alpha", "beta"];
const refuse = () => {};
const text = ref<string | null>("beta");
const day = ref<string | null>("2026-11-05");
const time = ref<string | null>("09:30");
const count = ref<number | null>(3);

function clear() {
  text.value = null;
  day.value = null;
  time.value = null;
  count.value = null;
}
</script>

<template>
  <div data-slot="example-controlled-controls" style="display: flex; gap: 1rem">
    <form aria-label="refused" style="display: flex; flex-direction: column; gap: 0.5rem; width: 18rem">
      <Switch name="switch" value="on" :model-value="true" label="Switch" @update:model-value="refuse" />
      <Checkbox name="checkbox" value="yes" :model-value="true" label="Checkbox" @update:model-value="refuse" />
      <RadioGroup name="radio" :items="items" model-value="beta" aria-label="Radio" @update:model-value="refuse" />
      <Select name="select" :items="items" model-value="beta" aria-label="Select" @update:model-value="refuse" />
      <Combobox name="combobox" :items="items" model-value="beta" aria-label="Combobox" @update:model-value="refuse" />
      <DateInput name="date" model-value="2026-11-05" aria-label="Date" @update:model-value="refuse" />
      <TimeInput name="time" model-value="09:30" aria-label="Time" @update:model-value="refuse" />
      <NumberInput name="number" :model-value="3" aria-label="Number" @update:model-value="refuse" />
      <TagsInput name="tags" :model-value="items" aria-label="Tags" @update:model-value="refuse" />
      <Calendar model-value="2026-11-05" @update:model-value="refuse" />
    </form>
    <form aria-label="cleared" style="display: flex; flex-direction: column; gap: 0.5rem; width: 18rem">
      <button type="button" @click="clear">Clear</button>
      <RadioGroup v-model="text" name="radio" :items="items" aria-label="Radio" />
      <Select v-model="text" name="select" :items="items" aria-label="Select" />
      <Combobox v-model="text" name="combobox" :items="items" aria-label="Combobox" />
      <DateInput v-model="day" name="date" aria-label="Date" />
      <TimeInput v-model="time" name="time" aria-label="Time" />
      <NumberInput v-model="count" name="number" aria-label="Number" />
      <Calendar v-model="day" />
    </form>
  </div>
</template>
