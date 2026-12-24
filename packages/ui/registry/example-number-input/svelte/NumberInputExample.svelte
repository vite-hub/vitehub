<script lang="ts">
  import { NumberInput } from "../../number-input/svelte/index.ts";

  let replicas = $state<number | null>(2);
</script>

<div data-slot="example-number-input" style="display: flex; flex-direction: column; align-items: flex-start; gap: 0.75rem">
  <NumberInput bind:value={replicas} min={1} max={10} aria-label="Replicas" />
  <NumberInput step={0.5} defaultValue={1.5} size="sm" aria-label="Memory in GB" />
  <NumberInput defaultValue={0} aria-label="Retries" invalid />
</div>
