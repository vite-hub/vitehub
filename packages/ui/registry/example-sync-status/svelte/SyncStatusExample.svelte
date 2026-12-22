<script lang="ts">
  import { Button } from "../../button/svelte/index.ts";
  import { SyncStatus, SyncStatusIndicator, SyncStatusLabel } from "../../sync-status/svelte/index.ts";
  import type { SyncStatusValue } from "../../sync-status/svelte/index.ts";

  const order: SyncStatusValue[] = ["synchronizing", "synchronized", "error", "loading"];
  let turn = $state(0);
</script>

<div data-slot="example-sync-status" style="display: flex; flex-direction: column; align-items: flex-start; gap: 0.5rem">
  <SyncStatus status="loading" />
  <SyncStatus status="synchronizing" />
  <SyncStatus status="synchronized" />
  <SyncStatus status="error" />
  <SyncStatus status="synchronized">
    <SyncStatusIndicator />
    <SyncStatusLabel>Saved 2 min ago</SyncStatusLabel>
  </SyncStatus>
  <SyncStatus status={order[turn % order.length] ?? "loading"} />
  <Button size="sm" label="Next status" onclick={() => (turn += 1)} />
</div>
