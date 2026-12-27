<script lang="ts">
  import { Calendar } from "../../.generated/svelte/components/vitehub/calendar/index.ts";
  import { Checkbox } from "../../.generated/svelte/components/vitehub/checkbox/index.ts";
  import { Combobox } from "../../.generated/svelte/components/vitehub/combobox/index.ts";
  import { DateInput } from "../../.generated/svelte/components/vitehub/date-input/index.ts";
  import { NumberInput } from "../../.generated/svelte/components/vitehub/number-input/index.ts";
  import { RadioGroup } from "../../.generated/svelte/components/vitehub/radio-group/index.ts";
  import { Select } from "../../.generated/svelte/components/vitehub/select/index.ts";
  import { Switch } from "../../.generated/svelte/components/vitehub/switch/index.ts";
  import { TagsInput } from "../../.generated/svelte/components/vitehub/tags-input/index.ts";
  import { TimeInput } from "../../.generated/svelte/components/vitehub/time-input/index.ts";

  const items = ["alpha", "beta"];
  const refuse = () => {};
  let text = $state<string | null>("beta");
  let day = $state<string | null>("2026-11-05");
  let time = $state<string | null>("09:30");
  let count = $state<number | null>(3);

  function clear() {
    text = null;
    day = null;
    time = null;
    count = null;
  }
</script>

<div data-slot="example-controlled-controls" style="display: flex; gap: 1rem">
  <form aria-label="refused" style="display: flex; flex-direction: column; gap: 0.5rem; width: 18rem">
    <Switch name="switch" value="on" bind:checked={() => true, refuse} label="Switch" />
    <Checkbox name="checkbox" value="yes" bind:checked={() => true, refuse} label="Checkbox" />
    <RadioGroup name="radio" {items} bind:value={() => "beta", refuse} aria-label="Radio" />
    <Select name="select" {items} bind:value={() => "beta", refuse} aria-label="Select" />
    <Combobox name="combobox" {items} bind:value={() => "beta", refuse} aria-label="Combobox" />
    <DateInput name="date" bind:value={() => "2026-11-05", refuse} aria-label="Date" />
    <TimeInput name="time" bind:value={() => "09:30", refuse} aria-label="Time" />
    <NumberInput name="number" bind:value={() => 3, refuse} aria-label="Number" />
    <TagsInput name="tags" bind:value={() => items, refuse} aria-label="Tags" />
    <Calendar bind:value={() => "2026-11-05", refuse} />
  </form>
  <form aria-label="cleared" style="display: flex; flex-direction: column; gap: 0.5rem; width: 18rem">
    <button type="button" onclick={clear}>Clear</button>
    <RadioGroup bind:value={text} name="radio" {items} aria-label="Radio" />
    <Select bind:value={() => text, (next) => (text = next === null ? null : String(next))} name="select" {items} aria-label="Select" />
    <Combobox bind:value={() => text, (next) => (text = typeof next === "string" ? next : null)} name="combobox" {items} aria-label="Combobox" />
    <DateInput bind:value={day} name="date" aria-label="Date" />
    <TimeInput bind:value={time} name="time" aria-label="Time" />
    <NumberInput bind:value={count} name="number" aria-label="Number" />
    <Calendar bind:value={day} />
  </form>
</div>
