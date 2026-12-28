<script lang="ts">
  import { MenuGroup, MenuGroupLabel } from "@ui-sdk/svelte/menu";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { DropdownMenuGroupProps, DropdownMenuGroupSlots } from "../types.ts";

  let { label, children, ...rest }: SvelteProps<DropdownMenuGroupProps, NoEmits, DropdownMenuGroupSlots> & Omit<ComponentProps<typeof MenuGroup>, keyof DropdownMenuGroupProps | "children" | "render"> = $props();
</script>

<MenuGroup {...rest} >
  {#snippet render({ props: part, state, children: inner })}<div {...part} data-slot="dropdown-menu-group">{@render inner?.(state)}</div>{/snippet}
  {#if label}<MenuGroupLabel>{#snippet render({ props: part, state, children: inner })}<div {...part} data-slot="dropdown-menu-label">{@render inner?.(state)}</div>{/snippet}{label}</MenuGroupLabel>{/if}
  {@render children?.()}
</MenuGroup>
