<script lang="ts">
  import { MenuContent } from "@ui-sdk/svelte/menu";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { DropdownMenuContentProps, DropdownMenuContentSlots } from "../types.ts";

  let { side = "bottom", align = "start", sideOffset = 4, children, ...rest }: SvelteProps<DropdownMenuContentProps, NoEmits, DropdownMenuContentSlots> & Omit<ComponentProps<typeof MenuContent>, keyof DropdownMenuContentProps | "children" | "render"> = $props();
</script>

<MenuContent {...rest} {side} {align} {sideOffset}>
  {#snippet render({ props: part, state, children: inner })}<div {...part} data-slot="dropdown-menu-content">{@render inner?.(state)}</div>{/snippet}
  {@render children?.()}
</MenuContent>
