<script setup lang="ts">
import { ref } from "vue";
import { Calendar } from "../../../registry/calendar/index.ts";
import { Checkbox } from "../../../registry/checkbox/index.ts";
import type { CheckboxValue } from "../../../registry/checkbox/index.ts";
import { Combobox, ComboboxContent, ComboboxInput, ComboboxItem, ComboboxList } from "../../../registry/combobox/index.ts";
import type { ComboboxCreateEvent, ComboboxValue } from "../../../registry/combobox/index.ts";
import { DateInput } from "../../../registry/date-input/index.ts";
import CalendarExample from "../../../registry/example-calendar/CalendarExample.vue";
import CheckboxExample from "../../../registry/example-checkbox/CheckboxExample.vue";
import ComboboxExample from "../../../registry/example-combobox/ComboboxExample.vue";
import DateInputExample from "../../../registry/example-date-input/DateInputExample.vue";
import NumberInputExample from "../../../registry/example-number-input/NumberInputExample.vue";
import PopoverExample from "../../../registry/example-popover/PopoverExample.vue";
import RadioGroupExample from "../../../registry/example-radio-group/RadioGroupExample.vue";
import SelectExample from "../../../registry/example-select/SelectExample.vue";
import SwitchExample from "../../../registry/example-switch/SwitchExample.vue";
import TagsInputExample from "../../../registry/example-tags-input/TagsInputExample.vue";
import TimeInputExample from "../../../registry/example-time-input/TimeInputExample.vue";
import { NumberInput } from "../../../registry/number-input/index.ts";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "../../../registry/popover/index.ts";
import { RadioGroup } from "../../../registry/radio-group/index.ts";
import { Select } from "../../../registry/select/index.ts";
import { Switch } from "../../../registry/switch/index.ts";
import { TagsInput } from "../../../registry/tags-input/index.ts";
import { TimeInput } from "../../../registry/time-input/index.ts";

const examples = [
  ["select", SelectExample],
  ["combobox", ComboboxExample],
  ["switch", SwitchExample],
  ["checkbox", CheckboxExample],
  ["radio-group", RadioGroupExample],
  ["popover", PopoverExample],
  ["calendar", CalendarExample],
  ["date-input", DateInputExample],
  ["time-input", TimeInputExample],
  ["number-input", NumberInputExample],
  ["tags-input", TagsInputExample],
] as const;

const select = ref<string | number | null>(null);
const owner = ref<ComboboxValue>(null);
const labels = ref<ComboboxValue>(["bug"]);
const created = ref<string[]>([]);
const enabled = ref(false);
const accepted = ref<CheckboxValue>(false);
const plan = ref<string | null>("hobby");
const popover = ref(false);
const day = ref<string | null>("2026-11-10");
const date = ref<string | null>(null);
const time = ref<string | null>(null);
const count = ref<number | null>(2);
const tags = ref<string[]>(["one"]);
const typedSelect = ref<string | number | null>(null);
const lateChoice = ref<ComboboxValue>("abc");
const lateItems = ref<{ value: string; label: string }[]>([]);
const radioBoundary = ref("a");
const people = [
  { label: "Maria", value: "maria" },
  { label: "Kenji", value: "kenji" },
  { label: "Ada", value: "ada" },
];

function create({ query }: ComboboxCreateEvent) {
  created.value = [...created.value, query];
}
</script>

<template>
  <main class="cases">
    <div v-for="[id, example] in examples" :key="id" class="case" :data-case="id">
      <component :is="example" />
    </div>
  </main>
  <section class="probes">
    <form class="probe" data-probe="typed-select">
      <Select v-model="typedSelect" name="choice" :items="[{ value: 1, label: 'Number' }, { value: '1', label: 'Text' }]" />
      <output data-model="typed-select">{{ JSON.stringify(typedSelect) }}</output>
    </form>
    <div class="probe" data-probe="combobox-labels">
      <Combobox v-model="lateChoice" :items="lateItems" aria-label="Loaded label" />
      <button type="button" @click="lateItems = [{ value: 'abc', label: 'Alphabet' }]">Load options</button>
      <Combobox default-value="abc">
        <ComboboxInput aria-label="Slotted label" />
        <ComboboxContent><ComboboxList><ComboboxItem value="abc" label="Alphabet" /></ComboboxList></ComboboxContent>
      </Combobox>
      <Combobox multiple :default-value="['abc']">
        <ComboboxInput aria-label="Slotted chip" />
        <ComboboxContent><ComboboxList><ComboboxItem value="abc" label="Alphabet" /></ComboboxList></ComboboxContent>
      </Combobox>
    </div>
    <div class="probe" data-probe="radio-boundary">
      <RadioGroup v-model="radioBoundary" :items="['a', 'b']" :loop="false" />
      <output data-model="radio-boundary">{{ JSON.stringify(radioBoundary) }}</output>
    </div>
    <div class="probe" data-probe="checkbox-description">
      <Checkbox label="Terms" aria-describedby="terms-error" />
      <Checkbox label="Policy" description="Read before accepting" aria-describedby="terms-error" />
      <span id="terms-error">Acceptance required</span>
    </div>
    <form class="probe" data-probe="tags-reset">
      <TagsInput name="tags" :default-value="['first']" />
      <button type="reset">Reset tags</button>
    </form>
    <div class="probe" data-probe="select">
      <Select v-model="select" :items="['Alpha', 'Beta', 'Gamma']" placeholder="Pick one" aria-label="Probe select" />
      <output data-model="select">{{ JSON.stringify(select) }}</output>
    </div>
    <div class="probe" data-probe="combobox">
      <Combobox v-model="owner" :items="people" placeholder="Search people" aria-label="Probe owner" />
      <output data-model="combobox">{{ JSON.stringify(owner) }}</output>
    </div>
    <div class="probe" data-probe="combobox-multiple">
      <Combobox v-model="labels" :items="['bug', 'docs', 'feature']" multiple creatable placeholder="Add a label" aria-label="Probe labels" @create="create" />
      <output data-model="combobox-multiple">{{ JSON.stringify(labels) }}</output>
      <output data-model="combobox-created">{{ JSON.stringify(created) }}</output>
    </div>
    <div class="probe" data-probe="switch">
      <Switch v-model="enabled" label="Probe switch" />
      <output data-model="switch">{{ JSON.stringify(enabled) }}</output>
    </div>
    <div class="probe" data-probe="checkbox">
      <Checkbox v-model="accepted" label="Probe checkbox" />
      <output data-model="checkbox">{{ JSON.stringify(accepted) }}</output>
    </div>
    <div class="probe" data-probe="radio-group">
      <RadioGroup v-model="plan" :items="[{ label: 'Hobby', value: 'hobby' }, { label: 'Pro', value: 'pro' }, { label: 'Team', value: 'team' }]" aria-label="Probe plan" />
      <output data-model="radio-group">{{ JSON.stringify(plan) }}</output>
    </div>
    <div class="probe" data-probe="popover">
      <Popover v-model:open="popover">
        <PopoverTrigger>Probe popover</PopoverTrigger>
        <PopoverContent>
          <input aria-label="Probe popover field">
          <PopoverClose>Close</PopoverClose>
        </PopoverContent>
      </Popover>
      <output data-model="popover">{{ JSON.stringify(popover) }}</output>
    </div>
    <div class="probe" data-probe="calendar">
      <Calendar v-model="day" />
      <output data-model="calendar">{{ JSON.stringify(day) }}</output>
    </div>
    <div class="probe" data-probe="date-input">
      <DateInput v-model="date" locale="en-US" aria-label="Probe date" />
      <output data-model="date-input">{{ JSON.stringify(date) }}</output>
    </div>
    <div class="probe" data-probe="time-input">
      <TimeInput v-model="time" :hour-cycle="24" aria-label="Probe time" />
      <output data-model="time-input">{{ JSON.stringify(time) }}</output>
    </div>
    <div class="probe" data-probe="number-input">
      <NumberInput v-model="count" :min="0" :max="5" aria-label="Probe count" />
      <output data-model="number-input">{{ JSON.stringify(count) }}</output>
    </div>
    <div class="probe" data-probe="tags-input">
      <TagsInput v-model="tags" placeholder="Add a tag" aria-label="Probe tags" />
      <output data-model="tags-input">{{ JSON.stringify(tags) }}</output>
    </div>
  </section>
</template>
