<script setup lang="ts">
import { useTemplateRef } from "vue";
import { Checkbox } from "../../../registry/checkbox/index.ts";
import { Combobox } from "../../../registry/combobox/index.ts";
import { DateInput } from "../../../registry/date-input/index.ts";
import { NumberInput } from "../../../registry/number-input/index.ts";
import { RadioGroup } from "../../../registry/radio-group/index.ts";
import { Select } from "../../../registry/select/index.ts";
import { Switch } from "../../../registry/switch/index.ts";
import { TagsInput } from "../../../registry/tags-input/index.ts";
import { TimeInput } from "../../../registry/time-input/index.ts";

const kinds = ["value", "empty", "disabled"];
const items = ["alpha", "beta"];
const tags = useTemplateRef<InstanceType<typeof TagsInput>[]>("tags");
const focusTags = () => tags.value?.[0]?.$el.querySelector("input:not([type=hidden])").focus();
</script>

<template>
  <div data-slot="example-form-controls" style="display: flex; gap: 1rem">
    <form v-for="kind in kinds" :key="kind" :aria-label="kind" style="display: flex; flex-direction: column; gap: 0.5rem; width: 18rem">
      <Switch name="switch" value="on" :default-value="kind !== 'empty'" :disabled="kind === 'disabled'" label="Switch" />
      <Checkbox name="checkbox" value="yes" :default-value="kind !== 'empty'" :disabled="kind === 'disabled'" label="Checkbox" />
      <RadioGroup name="radio" :items="items" :default-value="kind === 'empty' ? undefined : 'beta'" :disabled="kind === 'disabled'" aria-label="Radio" />
      <Select name="select" :items="items" :default-value="kind === 'empty' ? undefined : 'beta'" :disabled="kind === 'disabled'" aria-label="Select" />
      <Combobox name="combobox" :items="items" :default-value="kind === 'empty' ? undefined : 'beta'" :disabled="kind === 'disabled'" aria-label="Combobox" />
      <Combobox name="comboboxes" :items="items" multiple :default-value="kind === 'empty' ? undefined : items" :disabled="kind === 'disabled'" aria-label="Comboboxes" />
      <DateInput name="date" :default-value="kind === 'empty' ? undefined : '2026-11-05'" :disabled="kind === 'disabled'" aria-label="Date" />
      <TimeInput name="time" :default-value="kind === 'empty' ? undefined : '09:30'" :disabled="kind === 'disabled'" aria-label="Time" />
      <NumberInput name="number" :default-value="kind === 'empty' ? undefined : 3" :disabled="kind === 'disabled'" aria-label="Number" />
      <TagsInput ref="tags" name="tags" :default-value="kind === 'empty' ? undefined : items" :disabled="kind === 'disabled'" aria-label="Tags" />
    </form>
    <button type="button" @click="focusTags">Focus the tags</button>
  </div>
</template>
