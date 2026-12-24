<script lang="ts">
  import "../../core/vitehub.css";
  import "../tooltip.css";
  import { Tooltip as TooltipRoot } from "@ui-sdk/svelte/tooltip";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TooltipEmits, TooltipProps, TooltipSlots } from "../types.ts";
  import TooltipContent from "./TooltipContent.svelte";

  let { open = $bindable(), defaultOpen = false, delay, label, onOpenChange, children }: SvelteProps<TooltipProps, TooltipEmits, TooltipSlots> = $props();
</script>

<TooltipRoot bind:open defaultOpen={defaultOpen || undefined} {delay} {onOpenChange}>
  {@render children?.()}
  {#if label}<TooltipContent>{label}</TooltipContent>{/if}
</TooltipRoot>
