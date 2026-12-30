<script lang="ts">
  import Check from "@lucide/svelte/icons/check";
  import { SelectItem as SelectItemPart, SelectItemIndicator } from "@ui-sdk/svelte/select";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { SelectItemProps, SelectItemSlots } from "../types.ts";

  type Contract = SvelteProps<SelectItemProps, NoEmits, SelectItemSlots>;

  let { value, label, description, disabled = false, children, ...rest }: Contract & Omit<ComponentProps<typeof SelectItemPart>, keyof Contract> = $props();
</script>

<SelectItemPart {...rest} {value} {label} disabled={disabled || undefined}>
  <span data-slot="select-item-label">
    {#if children}{@render children()}{:else}{label ?? String(value)}{/if}
    {#if description}<span data-slot="select-item-description">{description}</span>{/if}
  </span>
  <SelectItemIndicator><Check aria-hidden="true" /></SelectItemIndicator>
</SelectItemPart>
