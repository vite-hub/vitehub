<script lang="ts">
  import { MenuItem } from "@ui-sdk/svelte/menu";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { DropdownMenuItemProps, DropdownMenuItemSlots } from "../types.ts";

  let { value, destructive = false, inset = false, disabled = false, children, ...rest }: SvelteProps<DropdownMenuItemProps, NoEmits, DropdownMenuItemSlots> & Omit<ComponentProps<typeof MenuItem>, keyof DropdownMenuItemProps | "children" | "render"> = $props();
</script>

<MenuItem {...rest} {value} destructive={destructive || undefined} disabled={disabled || undefined} data-inset={inset ? "" : undefined}>
  {#snippet render({ props: part, state, children: inner })}<div {...part} data-slot="dropdown-menu-item">{@render inner?.(state)}</div>{/snippet}
  {@render children?.()}
</MenuItem>
