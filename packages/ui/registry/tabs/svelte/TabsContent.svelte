<script lang="ts">
  import { TabsPanel } from "@ui-sdk/svelte/tabs";
  import type { ComponentProps } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TabsContentProps } from "../types.ts";

  let { value, ...rest }: SvelteProps<TabsContentProps> & Omit<ComponentProps<typeof TabsPanel>, keyof TabsContentProps | "render"> = $props();
</script>

<TabsPanel {...rest} {value}>
  {#snippet render({ props: part, state, children: inner })}<div {...part} data-slot="tabs-content">{@render inner?.(state)}</div>{/snippet}
</TabsPanel>
