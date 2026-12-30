<script lang="ts">
  import "../../core/vitehub.css";
  import "../command.css";
  import { Dialog, DialogBackdrop, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/svelte/dialog";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CommandDialogEmits, CommandDialogProps, CommandDialogSlots } from "../types.ts";
  import Command from "./Command.svelte";

  let { open = $bindable(), defaultOpen = false, title = "Command palette", description = "Search for a command to run.", onOpenChange, onAction, trigger, children }: SvelteProps<CommandDialogProps, CommandDialogEmits, CommandDialogSlots> = $props();

  function run(event: { value: string }) {
    onAction?.(event);
    open = false;
    onOpenChange?.(false);
  }
</script>

<Dialog bind:open defaultOpen={defaultOpen || undefined} {onOpenChange}>
  {@render trigger?.()}
  <DialogBackdrop data-slot="dialog-backdrop" />
  <DialogContent>
    {#snippet render({ props: part, state, children: inner })}<div {...part} data-slot="command-dialog">{@render inner?.(state)}</div>{/snippet}
    <DialogTitle>
      {#snippet render({ props: part })}<h2 {...part} data-slot="command-dialog-title">{title}</h2>{/snippet}
    </DialogTitle>
    <DialogDescription>
      {#snippet render({ props: part })}<p {...part} data-slot="command-dialog-description">{description}</p>{/snippet}
    </DialogDescription>
    <Command onAction={run}>{@render children?.()}</Command>
  </DialogContent>
</Dialog>
