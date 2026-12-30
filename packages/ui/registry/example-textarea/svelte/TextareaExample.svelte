<script lang="ts">
  import { Textarea } from "../../textarea/svelte/index.ts";

  let notes = $state("");
</script>

<div data-slot="example-textarea" style="display: flex; flex-direction: column; gap: 0.75rem; max-width: 24rem">
  <Textarea bind:value={notes} aria-label="Notes" placeholder="What changed?" />
  <Textarea aria-label="Reason" invalid />
</div>
