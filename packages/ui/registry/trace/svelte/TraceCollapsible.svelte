<script lang="ts">
  import { Collapsible } from "@ui-sdk/svelte/collapsible";
  import type { ComponentProps } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TraceCollapsibleEmits, TraceCollapsibleProps, TraceCollapsibleSlots } from "../types.ts";

  let { open = $bindable(), defaultOpen = false, onOpenChange, children, ...rest }: SvelteProps<TraceCollapsibleProps, TraceCollapsibleEmits, TraceCollapsibleSlots> & Omit<ComponentProps<typeof Collapsible>, keyof TraceCollapsibleProps | "onOpenChange" | "children" | "render"> = $props();
</script>

<Collapsible {...rest} bind:open {defaultOpen} onOpenChange={(next) => onOpenChange?.(next)}>
  {#snippet render({ props: part, state, children: inner })}<div {...part} data-slot="trace-collapsible">{@render inner?.(state)}</div>{/snippet}
  {@render children?.()}
</Collapsible>
