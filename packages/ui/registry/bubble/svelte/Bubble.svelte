<script lang="ts">
  import "../../core/vitehub.css";
  import "../bubble.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { BubbleProps, BubbleSlots } from "../types.ts";

  let { align = "start", variant = "solid", tone = "neutral", children, ...rest }: SvelteProps<BubbleProps, NoEmits, BubbleSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

<div {...rest} data-slot="bubble" data-align={align} data-variant={variant} data-tone={tone}>{@render children?.()}</div>
