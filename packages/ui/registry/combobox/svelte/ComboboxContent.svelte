<script lang="ts">
  import { ComboboxContent as ComboboxContentPart } from "@ui-sdk/svelte/combobox";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { ComboboxContentProps, ComboboxContentSlots } from "../types.ts";

  type Contract = SvelteProps<ComboboxContentProps, NoEmits, ComboboxContentSlots>;

  let { side = "bottom", align = "start", sideOffset = 5, alignOffset = -1, children, ...rest }: Contract & Omit<ComponentProps<typeof ComboboxContentPart>, keyof Contract> = $props();
</script>

<ComboboxContentPart {...rest} {side} {align} {sideOffset} {alignOffset}>{@render children?.()}</ComboboxContentPart>
