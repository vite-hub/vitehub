<script lang="ts">
  import "../../core/vitehub.css";
  import "../tabs.css";
  import { Tabs as TabsRoot } from "@ui-sdk/svelte/tabs";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TabsEmits, TabsProps, TabsSlots } from "../types.ts";

  let { value = $bindable(), defaultValue, orientation = "horizontal", onValueChange, children, ...rest }: SvelteProps<TabsProps, TabsEmits, TabsSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

<TabsRoot
  {...rest}
  data-slot="tabs"
  bind:value={() => value, (next) => { if (next !== null) value = next; }}
  {defaultValue}
  {orientation}
  onValueChange={(next) => { if (next !== null) onValueChange?.(next); }}
>{@render children?.()}</TabsRoot>
