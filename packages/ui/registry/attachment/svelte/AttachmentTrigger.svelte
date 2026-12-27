<script lang="ts">
  import type { HTMLButtonAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { AttachmentTriggerSlots } from "../types.ts";

  let { render, children, ...rest }: SvelteProps<NoEmits, NoEmits, AttachmentTriggerSlots> & Omit<HTMLButtonAttributes, "children"> = $props();
</script>

{#if render}
  {@render render({ props: { ...rest, "data-focus-inset": "", "data-slot": "attachment-trigger" }, children: () => children })}
{:else}
  <button type="button" {...rest} data-focus-inset data-slot="attachment-trigger">{@render children?.()}</button>
{/if}
