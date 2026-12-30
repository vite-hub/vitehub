<script lang="ts">
  import { DateInput } from "../../date-input/svelte/index.ts";

  let start = $state<string | null>("2026-11-02");
</script>

<div data-slot="example-date-input" style="display: flex; flex-direction: column; align-items: flex-start; gap: 0.75rem">
  <DateInput bind:value={start} aria-label="Start date" />
  <DateInput size="sm" aria-label="End date" />
  <DateInput defaultValue="2026-13-40" aria-label="Expiry" invalid />
</div>
