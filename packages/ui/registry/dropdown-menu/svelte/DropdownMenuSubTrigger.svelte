<script lang="ts">
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import { MenuSubTrigger } from "@ui-sdk/svelte/menu";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { DropdownMenuSubTriggerProps, DropdownMenuSubTriggerSlots } from "../types.ts";

  let { inset = false, disabled = false, children, ...rest }: SvelteProps<DropdownMenuSubTriggerProps, NoEmits, DropdownMenuSubTriggerSlots> & Omit<ComponentProps<typeof MenuSubTrigger>, keyof DropdownMenuSubTriggerProps | "children" | "render"> = $props();
</script>

<MenuSubTrigger {...rest} disabled={disabled || undefined} data-inset={inset ? "" : undefined}>
  {#snippet render({ props: part, state, children: inner })}<div {...part} data-slot="dropdown-menu-sub-trigger">{@render inner?.(state)}</div>{/snippet}
  {@render children?.()}
  <ChevronRight data-slot="dropdown-menu-sub-icon" aria-hidden="true" />
</MenuSubTrigger>
