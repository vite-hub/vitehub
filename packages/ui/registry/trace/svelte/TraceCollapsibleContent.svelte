<script lang="ts">
  import { CollapsiblePanel } from "@ui-sdk/svelte/collapsible";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TraceCollapsibleContentSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, TraceCollapsibleContentSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

<CollapsiblePanel>
  {#snippet render({ props: part, state, children: inner })}<div {...part} data-slot="trace-collapsible-content">{@render inner?.(state)}</div>{/snippet}
  <div {...rest} data-slot="trace-collapsible-content-inner">{@render children?.()}</div>
</CollapsiblePanel>
