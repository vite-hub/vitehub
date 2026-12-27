<script lang="ts">
  import { MenuRadioGroup } from "@ui-sdk/svelte/menu";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { DropdownMenuRadioGroupProps, DropdownMenuRadioGroupEmits, DropdownMenuRadioGroupSlots } from "../types.ts";

  let { value = $bindable(), defaultValue, onValueChange, children, ...rest }: SvelteProps<DropdownMenuRadioGroupProps, DropdownMenuRadioGroupEmits, DropdownMenuRadioGroupSlots> & Omit<ComponentProps<typeof MenuRadioGroup>, "value" | "defaultValue" | "onValueChange" | "children" | "render"> = $props();
</script>

<MenuRadioGroup {...rest} bind:value {defaultValue} {onValueChange}>
  {#snippet render({ props: part, state, children: inner })}<div {...part} data-slot="dropdown-menu-radio-group">{@render inner?.(state)}</div>{/snippet}
  {@render children?.()}
</MenuRadioGroup>
