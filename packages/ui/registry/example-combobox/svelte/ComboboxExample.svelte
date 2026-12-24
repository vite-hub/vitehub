<script lang="ts">
  import { Combobox } from "../../combobox/svelte/index.ts";
  import type { ComboboxCreateEvent, ComboboxValue } from "../../combobox/svelte/index.ts";

  let owner = $state<ComboboxValue>("maria");
  let labels = $state(["bug", "docs", "feature"]);
  let selected = $state<ComboboxValue>(["bug"]);
  const people = [
    { label: "Maria", value: "maria", description: "Owner" },
    { label: "Kenji", value: "kenji", description: "Member" },
    { label: "Ada", value: "ada", description: "Member" },
  ];

  function create({ query }: ComboboxCreateEvent) {
    labels = [...labels, query];
    selected = [...(Array.isArray(selected) ? selected : []), query];
  }
</script>

<div data-slot="example-combobox" style="display: flex; flex-direction: column; gap: 0.75rem; max-width: 20rem">
  <Combobox bind:value={owner} items={people} placeholder="Search people" aria-label="Owner" />
  <Combobox bind:value={selected} items={labels} multiple creatable placeholder="Add a label" aria-label="Labels" onCreate={create} />
</div>
