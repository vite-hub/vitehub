<script lang="ts">
  import Check from "@lucide/svelte/icons/check";
  import { ComboboxItem as ComboboxItemPart, ComboboxItemIndicator } from "@ui-sdk/svelte/combobox";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { ComboboxItemProps, ComboboxItemSlots } from "../types.ts";

  type Contract = SvelteProps<ComboboxItemProps, NoEmits, ComboboxItemSlots>;

  let { value, label, description, disabled = false, children, ...rest }: Contract & Omit<ComponentProps<typeof ComboboxItemPart>, keyof Contract> = $props();
</script>

<ComboboxItemPart {...rest} {value} label={label ?? value} disabled={disabled || undefined}>
  <span data-slot="combobox-item-label">
    {#if children}{@render children()}{:else}{label ?? value}{/if}
    {#if description}<span data-slot="combobox-item-description">{description}</span>{/if}
  </span>
  <ComboboxItemIndicator><Check aria-hidden="true" /></ComboboxItemIndicator>
</ComboboxItemPart>
