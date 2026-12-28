<script lang="ts">
  import { Select } from "../../select/svelte/index.ts";

  let region = $state<string | number | null>("auto");
  const regions = [
    { label: "Automatic", value: "auto", description: "The closest region to your users" },
    { label: "Frankfurt", value: "fra" },
    { label: "Virginia", value: "iad" },
    { label: "Tokyo", value: "nrt", disabled: true },
  ];
</script>

<div data-slot="example-select" style="display: flex; flex-direction: column; gap: 0.75rem; max-width: 16rem">
  <Select bind:value={region} items={regions} aria-label="Region" />
  <Select items={["Production", "Preview"]} size="sm" placeholder="Environment" aria-label="Environment" />
  <Select items={["Nightly"]} variant="ghost" defaultValue="Nightly" aria-label="Channel" />
  <Select items={["Node"]} placeholder="Runtime" aria-label="Runtime" invalid />
</div>
