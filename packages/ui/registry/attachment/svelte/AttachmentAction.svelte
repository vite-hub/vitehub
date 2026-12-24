<script lang="ts">
  import X from "@lucide/svelte/icons/x";
  import type { HTMLButtonAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { AttachmentActionProps, AttachmentActionSlots } from "../types.ts";

  let { label = "Remove", disabled = false, children, ...rest }: SvelteProps<AttachmentActionProps, NoEmits, AttachmentActionSlots> & Omit<HTMLButtonAttributes, "children" | "disabled"> = $props();
</script>

<button {...rest} type="button" data-slot="attachment-action" aria-label={label} {disabled}>
  {#if children}{@render children()}{:else}<X aria-hidden="true" />{/if}
</button>
