<script lang="ts">
  import { ComboboxList as ComboboxListPart } from "@ui-sdk/svelte/combobox";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { ComboboxListSlots } from "../types.ts";

  type Contract = SvelteProps<NoEmits, NoEmits, ComboboxListSlots>;

  let { children, ...rest }: Contract & Omit<ComponentProps<typeof ComboboxListPart>, keyof Contract> = $props();
</script>

<ComboboxListPart {...rest}>{@render children?.()}</ComboboxListPart>
