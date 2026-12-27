<script lang="ts">
  import Circle from "@lucide/svelte/icons/circle";
  import { MenuRadioItem, MenuItemIndicator } from "@ui-sdk/svelte/menu";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { DropdownMenuRadioItemProps, DropdownMenuRadioItemSlots } from "../types.ts";

  let { value, disabled = false, children, ...rest }: SvelteProps<DropdownMenuRadioItemProps, NoEmits, DropdownMenuRadioItemSlots> & Omit<ComponentProps<typeof MenuRadioItem>, keyof DropdownMenuRadioItemProps | "children" | "render"> = $props();
</script>

<MenuRadioItem {...rest} {value} disabled={disabled || undefined}>
  {#snippet render({ props: part, state, children: inner })}<div {...part} data-slot="dropdown-menu-radio-item">{@render inner?.(state)}</div>{/snippet}
  <MenuItemIndicator>{#snippet render({ props: part, state, children: inner })}<span {...part} data-slot="dropdown-menu-item-indicator">{@render inner?.(state)}</span>{/snippet}<Circle data-slot="dropdown-menu-radio-dot" aria-hidden="true" /></MenuItemIndicator>
  {@render children?.()}
</MenuRadioItem>
