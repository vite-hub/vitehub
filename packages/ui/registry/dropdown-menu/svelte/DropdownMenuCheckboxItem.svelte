<script lang="ts">
  import Check from "@lucide/svelte/icons/check";
  import { MenuCheckboxItem, MenuItemIndicator } from "@ui-sdk/svelte/menu";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { DropdownMenuCheckboxItemProps, DropdownMenuCheckboxItemEmits, DropdownMenuCheckboxItemSlots } from "../types.ts";

  let { checked = $bindable(), value, defaultChecked = false, disabled = false, onCheckedChange, children, ...rest }: SvelteProps<DropdownMenuCheckboxItemProps, DropdownMenuCheckboxItemEmits, DropdownMenuCheckboxItemSlots> & Omit<ComponentProps<typeof MenuCheckboxItem>, keyof DropdownMenuCheckboxItemProps | "onCheckedChange" | "children" | "render"> = $props();
</script>

<MenuCheckboxItem {...rest} bind:checked {value} defaultChecked={defaultChecked || undefined} disabled={disabled || undefined} {onCheckedChange}>
  {#snippet render({ props: part, state, children: inner })}<div {...part} data-slot="dropdown-menu-checkbox-item">{@render inner?.(state)}</div>{/snippet}
  <MenuItemIndicator>{#snippet render({ props: part, state, children: inner })}<span {...part} data-slot="dropdown-menu-item-indicator">{@render inner?.(state)}</span>{/snippet}<Check aria-hidden="true" /></MenuItemIndicator>
  {@render children?.()}
</MenuCheckboxItem>
