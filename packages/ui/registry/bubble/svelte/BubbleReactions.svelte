<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { BubbleReactionsProps, BubbleReactionsSlots } from "../types.ts";

  let { align = "end", side = "bottom", children, ...rest }: SvelteProps<BubbleReactionsProps, NoEmits, BubbleReactionsSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

<div {...rest} data-slot="bubble-reactions" data-align={align} data-side={side}>{@render children?.()}</div>
