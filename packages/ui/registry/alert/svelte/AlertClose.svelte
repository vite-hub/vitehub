<script lang="ts">
  import X from "@lucide/svelte/icons/x";
  import type { HTMLButtonAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { AlertCloseEmits, AlertCloseProps, AlertCloseSlots } from "../types.ts";

  let { label = "Dismiss", onClose, onclick, children, ...rest }: SvelteProps<AlertCloseProps, AlertCloseEmits, AlertCloseSlots> & Omit<HTMLButtonAttributes, "children"> = $props();
</script>

<button
  {...rest}
  type="button"
  data-slot="alert-close"
  aria-label={label}
  onclick={(event) => {
    onclick?.(event);
    onClose?.();
  }}
>
  {#if children}{@render children()}{:else}<X aria-hidden="true" />{/if}
</button>
