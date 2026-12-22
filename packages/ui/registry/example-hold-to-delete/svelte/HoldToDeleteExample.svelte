<script lang="ts">
  import { HoldToDelete } from "../../hold-to-delete/svelte/index.ts";

  let hidden = $state(false);
  let deleted = $state(false);
  let row: HTMLElement | undefined = $state();
</script>

<div data-slot="example-hold-to-delete" style="display: flex; align-items: center; gap: 0.75rem">
  <span bind:this={row} data-slot="example-hold-to-delete-item" style:display={hidden ? "none" : undefined}>{deleted ? "Deleted" : "draft.md"}</span>
  <HoldToDelete item={() => row} commit={() => { deleted = true; }} onDelete={() => (hidden = true)} onUndo={() => (hidden = false)} />
  <HoldToDelete label="" commit={() => {}} />
</div>
