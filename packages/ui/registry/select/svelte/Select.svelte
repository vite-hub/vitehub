<script lang="ts">
  import "../../core/vitehub.css";
  import "../select.css";
  import { Select as SelectPart } from "@ui-sdk/svelte/select";
  import type { ComponentProps } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import SelectContent from "./SelectContent.svelte";
  import SelectItem from "./SelectItem.svelte";
  import SelectTrigger from "./SelectTrigger.svelte";
  import SelectValue from "./SelectValue.svelte";
  import type { SelectEmits, SelectProps, SelectSlots } from "../types.ts";

  type Contract = SvelteProps<SelectProps, SelectEmits, SelectSlots>;

  let { value = $bindable(), defaultValue, open = $bindable(), defaultOpen = false, items, placeholder, size = "md", variant = "outline", invalid = false, disabled = false, required = false, name, onValueChange, onOpenChange, children, ...rest }: Contract & Omit<ComponentProps<typeof SelectTrigger>, keyof Contract> = $props();

  const options = $derived(items?.map((item) => (typeof item === "string" ? { label: item, value: item } : item)));
  const toValue = (item: unknown) => (item === "" ? "" : `${typeof item}:${String(item)}`);
</script>

<SelectPart
  bind:value
  bind:open
  {defaultValue}
  defaultOpen={defaultOpen || undefined}
  items={options}
  itemToValue={toValue}
  {placeholder}
  disabled={disabled || undefined}
  required={required || undefined}
  name={name ? "" : undefined}
  {onValueChange}
  {onOpenChange}
>
  {#if children}
    {@render children()}
  {:else}
    <SelectTrigger {...rest} {size} {variant} {invalid}><SelectValue /></SelectTrigger>
    <SelectContent>
      {#each options ?? [] as item (item.value)}
        <SelectItem {...item} />
      {/each}
    </SelectContent>
  {/if}
  {#if name}
    <input type="hidden" {name} value={String((value === undefined ? defaultValue : value) ?? "")} {disabled} />
  {/if}
</SelectPart>
