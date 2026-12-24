<script lang="ts">
  import { Calendar } from "../../calendar/svelte/index.ts";

  let day = $state<string | null>("2026-11-16");
</script>

<div data-slot="example-calendar" style="display: flex; gap: 0.75rem">
  <Calendar bind:value={day} min="2026-11-02" />
</div>
