<script lang="ts">
  import "../../core/vitehub.css";
  import "../card.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CardProps, CardSlots } from "../types.ts";

  let { variant = "outline", children, ...rest }: SvelteProps<CardProps, NoEmits, CardSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

<div {...rest} data-slot="card" data-variant={variant}>{@render children?.()}</div>
