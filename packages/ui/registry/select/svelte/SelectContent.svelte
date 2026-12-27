<script lang="ts">
  import { SelectContent as SelectContentPart } from "@ui-sdk/svelte/select";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { SelectContentProps, SelectContentSlots } from "../types.ts";

  type Contract = SvelteProps<SelectContentProps, NoEmits, SelectContentSlots>;

  let { side = "bottom", align = "start", sideOffset = 4, children, ...rest }: Contract & Omit<ComponentProps<typeof SelectContentPart>, keyof Contract> = $props();
</script>

<SelectContentPart {...rest} {side} {align} {sideOffset}>{@render children?.()}</SelectContentPart>
