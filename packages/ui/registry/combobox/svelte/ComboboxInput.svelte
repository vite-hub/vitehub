<script lang="ts">
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import X from "@lucide/svelte/icons/x";
  import { ComboboxChip, ComboboxChipRemove, ComboboxChips, ComboboxInput as ComboboxInputPart, ComboboxTrigger, ComboboxValue } from "@ui-sdk/svelte/combobox";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { useMultiple } from "./combobox-context.ts";
  import type { ComboboxInputProps, ComboboxInputSlots } from "../types.ts";

  type Contract = SvelteProps<ComboboxInputProps, NoEmits, ComboboxInputSlots>;

  let { placeholder, size = "md", invalid = false, removeLabel = "Remove", triggerLabel = "Show options", icon, ...rest }: Contract & Omit<ComponentProps<typeof ComboboxInputPart>, keyof Contract> = $props();

  const multiple = useMultiple();
  const valuesOf = (chips: unknown): string[] => (Array.isArray(chips) ? chips.map(String) : []);
</script>

{#snippet input()}
  <ComboboxInputPart {...rest} {...(invalid ? { "aria-invalid": true, "data-invalid": "" } : {})} {placeholder} />
{/snippet}

<div data-slot="combobox-control" data-size={size} data-invalid={invalid || undefined}>
  {#if multiple()}
    <ComboboxChips>
      <ComboboxValue>
        {#snippet children(state)}
          {#each valuesOf(state.value) as chip, index (chip)}
            <ComboboxChip value={chip}>
              <span data-slot="combobox-chip-label">{state.labels[index]}</span>
              <ComboboxChipRemove aria-label={`${removeLabel} ${state.labels[index]}`}><X aria-hidden="true" /></ComboboxChipRemove>
            </ComboboxChip>
          {/each}
        {/snippet}
      </ComboboxValue>
      {@render input()}
    </ComboboxChips>
  {:else}
    <span data-slot="combobox-field">{@render input()}</span>
  {/if}
  <ComboboxTrigger aria-label={triggerLabel}>
    {#if icon}{@render icon()}{:else}<ChevronDown aria-hidden="true" data-slot="combobox-trigger-icon" />{/if}
  </ComboboxTrigger>
</div>
