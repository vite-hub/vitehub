<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { DropdownMenuLabelProps, DropdownMenuLabelSlots } from "../types.ts";

  let { inset = false, children, ...rest }: SvelteProps<DropdownMenuLabelProps, NoEmits, DropdownMenuLabelSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

<div {...rest} data-slot="dropdown-menu-label" role="presentation" data-inset={inset ? "" : undefined}>{@render children?.()}</div>
