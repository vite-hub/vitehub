<script lang="ts">
  import X from "@lucide/svelte/icons/x";
  import { DialogBackdrop, DialogClose, DialogContent as DialogContentPart } from "@ui-sdk/svelte/dialog";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { DialogContentProps, DialogContentSlots } from "../types.ts";

  let { closeLabel = "Close", close, children, ...rest }: SvelteProps<DialogContentProps, NoEmits, DialogContentSlots> & Omit<ComponentProps<typeof DialogContentPart>, "children"> = $props();
</script>

<DialogBackdrop data-slot="dialog-backdrop" />
<DialogContentPart {...rest} data-slot="dialog-content">
  {@render children?.()}
  {#if close}{@render close()}{:else}<DialogClose data-slot="dialog-close" aria-label={closeLabel}><X aria-hidden="true" /></DialogClose>{/if}
</DialogContentPart>
