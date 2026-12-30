<script lang="ts">
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import { CollapsibleTrigger } from "@ui-sdk/svelte/collapsible";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TraceCollapsibleTriggerSlots } from "../types.ts";

  let { icon, children, ...rest }: SvelteProps<NoEmits, NoEmits, TraceCollapsibleTriggerSlots> & Omit<ComponentProps<typeof CollapsibleTrigger>, "children" | "render"> = $props();
</script>

<CollapsibleTrigger {...rest}>
  {#snippet render({ props: part, state, children: inner })}<button {...part} data-slot="trace-collapsible-trigger">{@render inner?.(state)}</button>{/snippet}
  {@render children?.()}
  <span data-slot="trace-icon" data-trace-chevron aria-hidden="true">{#if icon}{@render icon()}{:else}<ChevronRight />{/if}</span>
</CollapsibleTrigger>
