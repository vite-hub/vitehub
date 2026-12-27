<script lang="ts">
  import { ComboboxEmpty as ComboboxEmptyPart } from "@ui-sdk/svelte/combobox";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { ComboboxEmptyProps, ComboboxEmptySlots } from "../types.ts";

  type Contract = SvelteProps<ComboboxEmptyProps, NoEmits, ComboboxEmptySlots>;

  let { label = "No results", children, ...rest }: Contract & Omit<ComponentProps<typeof ComboboxEmptyPart>, keyof Contract> = $props();
</script>

<ComboboxEmptyPart {...rest}>{#if children}{@render children()}{:else}{label}{/if}</ComboboxEmptyPart>
