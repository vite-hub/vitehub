<script lang="ts">
  import Plus from "@lucide/svelte/icons/plus";
  import { ComboboxCreate as ComboboxCreatePart } from "@ui-sdk/svelte/combobox";
  import type { ComponentProps } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { ComboboxCreateEmits, ComboboxCreateProps, ComboboxCreateSlots } from "../types.ts";

  type Contract = SvelteProps<ComboboxCreateProps, ComboboxCreateEmits, ComboboxCreateSlots>;

  let { label = "Create", minLength = 1, onCreate, children: content, ...rest }: Contract & Omit<ComponentProps<typeof ComboboxCreatePart>, keyof Contract> = $props();
</script>

<ComboboxCreatePart {...rest} {minLength} onCreate={(query: string) => onCreate?.({ query })}>
  {#snippet children(state)}
    {#if content}
      {@render content({ query: state.query })}
    {:else}
      <Plus aria-hidden="true" />
      <span data-slot="combobox-create-label">{label} “{state.query}”</span>
    {/if}
  {/snippet}
</ComboboxCreatePart>
