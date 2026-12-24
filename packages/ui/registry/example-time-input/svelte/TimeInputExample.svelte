<script lang="ts">
  import { TimeInput } from "../../time-input/svelte/index.ts";

  let at = $state<string | null>("09:30");
</script>

<div data-slot="example-time-input" style="display: flex; flex-direction: column; align-items: flex-start; gap: 0.75rem">
  <TimeInput bind:value={at} hourCycle={24} aria-label="Run at" />
  <TimeInput granularity="second" size="sm" aria-label="Timeout" />
</div>
