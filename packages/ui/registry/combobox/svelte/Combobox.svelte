<script lang="ts">
  import "../../core/vitehub.css";
  import "../combobox.css";
  import { Combobox as ComboboxPart, ComboboxContent as ComboboxContentPart } from "@ui-sdk/svelte/combobox";
  import type { ComponentProps } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import ComboboxCreate from "./ComboboxCreate.svelte";
  import ComboboxEmpty from "./ComboboxEmpty.svelte";
  import ComboboxInput from "./ComboboxInput.svelte";
  import ComboboxItem from "./ComboboxItem.svelte";
  import ComboboxList from "./ComboboxList.svelte";
  import { provideMultiple } from "./combobox-context.ts";
  import type { ComboboxEmits, ComboboxProps, ComboboxSlots } from "../types.ts";

  type Contract = SvelteProps<ComboboxProps, ComboboxEmits, ComboboxSlots>;

  let { value = $bindable(), defaultValue, onValueChange, open = $bindable(), defaultOpen = false, onOpenChange, items, multiple = false, placeholder, creatable = false, createLabel = "Create", emptyLabel = "No results", size = "md", invalid = false, disabled = false, required = false, name, onCreate, children, ...rest }: Contract & Omit<ComponentProps<typeof ComboboxInput>, keyof Contract> = $props();

  const options = $derived(items?.map((item) => (typeof item === "string" ? { label: item, value: item } : item)));
  provideMultiple(() => multiple);
</script>

<ComboboxPart
  bind:value
  bind:open
  defaultValue={defaultValue ?? undefined}
  defaultOpen={defaultOpen || undefined}
  {onValueChange}
  {onOpenChange}
  {multiple}
  items={children ? undefined : options}
  disabled={disabled || undefined}
  required={required || undefined}
  {name}
>
  {#if children}
    {@render children()}
  {:else}
    <ComboboxInput {...rest} {placeholder} {size} {invalid} />
    <ComboboxContentPart side="bottom" align="start" sideOffset={5} alignOffset={-1}>
      {#if !creatable}<ComboboxEmpty label={emptyLabel} />{/if}
      <ComboboxList>
        {#each options ?? [] as item (item.value)}
          <ComboboxItem {...item} />
        {/each}
        {#if creatable}<ComboboxCreate label={createLabel} {onCreate} />{/if}
      </ComboboxList>
    </ComboboxContentPart>
  {/if}
</ComboboxPart>
