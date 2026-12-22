<script lang="ts">
  import { Button } from "../../button/svelte/index.ts";
  import { HoldToDelete } from "../../hold-to-delete/svelte/index.ts";

  let hidden = $state(false);
  let file = $state("draft.md");
  let deleted: string | undefined = $state();
  const remove = (name: string) => () => {
    deleted = name;
  };
  let row: HTMLElement | undefined = $state();
</script>

<div data-slot="example-hold-to-delete" style="display: flex; align-items: center; gap: 0.75rem">
  <span bind:this={row} data-slot="example-hold-to-delete-item" style:display={hidden ? "none" : undefined}>{deleted ? `Deleted ${deleted}` : file}</span>
  <HoldToDelete item={() => row} commit={remove(file)} onDelete={() => (hidden = true)} onUndo={() => (hidden = false)} />
  <HoldToDelete label="" commit={() => {}} />
  <Button size="sm" label="Next file" onclick={() => (file = "notes.md")} />
</div>
