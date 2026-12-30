<script lang="ts">
  import { TabsTab } from "@ui-sdk/svelte/tabs";
  import type { ComponentProps } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TabsTriggerProps } from "../types.ts";

  let { disabled = false, ...rest }: SvelteProps<TabsTriggerProps> & Omit<ComponentProps<typeof TabsTab>, keyof TabsTriggerProps | "render"> = $props();
</script>

<TabsTab {...rest} disabled={disabled || undefined}>
  {#snippet render({ props: part, state, children: inner })}<button {...part} data-slot="tabs-trigger">{@render inner?.(state)}</button>{/snippet}
</TabsTab>
