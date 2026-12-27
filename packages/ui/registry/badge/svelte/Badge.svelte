<script lang="ts">
  import "../../core/vitehub.css";
  import "../badge.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { BadgeProps, BadgeSlots } from "../types.ts";

  let { tone = "neutral", variant = "soft", size = "md", label, icon, children, ...rest }: SvelteProps<BadgeProps, NoEmits, BadgeSlots> & Omit<HTMLAttributes<HTMLSpanElement>, "children"> = $props();
</script>

<span {...rest} data-slot="badge" data-tone={tone} data-variant={variant} data-size={size}>
  {@render icon?.()}
  {#if children}{@render children()}{:else}{label}{/if}
</span>
