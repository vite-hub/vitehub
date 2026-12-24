<script lang="ts">
  import { Checkbox } from "../../.generated/svelte/components/vitehub/checkbox/index.ts";
  import { Combobox } from "../../.generated/svelte/components/vitehub/combobox/index.ts";
  import { DateInput } from "../../.generated/svelte/components/vitehub/date-input/index.ts";
  import { NumberInput } from "../../.generated/svelte/components/vitehub/number-input/index.ts";
  import { RadioGroup } from "../../.generated/svelte/components/vitehub/radio-group/index.ts";
  import { Select } from "../../.generated/svelte/components/vitehub/select/index.ts";
  import { Switch } from "../../.generated/svelte/components/vitehub/switch/index.ts";
  import { TagsInput } from "../../.generated/svelte/components/vitehub/tags-input/index.ts";
  import { TimeInput } from "../../.generated/svelte/components/vitehub/time-input/index.ts";

  const kinds = ["value", "empty", "disabled"];
  const items = ["alpha", "beta"];
  let tags: HTMLElement | undefined;
</script>

<div data-slot="example-form-controls" style="display: flex; gap: 1rem">
  {#each kinds as kind (kind)}
    <form aria-label={kind} style="display: flex; flex-direction: column; gap: 0.5rem; width: 18rem">
      <Switch name="switch" value="on" defaultChecked={kind !== "empty"} disabled={kind === "disabled"} label="Switch" />
      <Checkbox name="checkbox" value="yes" defaultChecked={kind !== "empty"} disabled={kind === "disabled"} label="Checkbox" />
      <RadioGroup name="radio" {items} defaultValue={kind === "empty" ? undefined : "beta"} disabled={kind === "disabled"} aria-label="Radio" />
      <Select name="select" {items} defaultValue={kind === "empty" ? undefined : "beta"} disabled={kind === "disabled"} aria-label="Select" />
      <Combobox name="combobox" {items} defaultValue={kind === "empty" ? undefined : "beta"} disabled={kind === "disabled"} aria-label="Combobox" />
      <Combobox name="comboboxes" {items} multiple defaultValue={kind === "empty" ? undefined : items} disabled={kind === "disabled"} aria-label="Comboboxes" />
      <DateInput name="date" defaultValue={kind === "empty" ? undefined : "2026-11-05"} disabled={kind === "disabled"} aria-label="Date" />
      <TimeInput name="time" defaultValue={kind === "empty" ? undefined : "09:30"} disabled={kind === "disabled"} aria-label="Time" />
      <NumberInput name="number" defaultValue={kind === "empty" ? undefined : 3} disabled={kind === "disabled"} aria-label="Number" />
      <TagsInput {@attach kind === "value" && ((element: HTMLElement) => void (tags = element))} name="tags" defaultValue={kind === "empty" ? undefined : items} disabled={kind === "disabled"} aria-label="Tags" />
    </form>
  {/each}
  <button type="button" onclick={() => tags?.focus()}>Focus the tags</button>
</div>
