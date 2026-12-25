<script lang="ts">
  import { TabsIndicator, TabsList as Part } from "@ui-sdk/svelte/tabs";
  import type { ComponentProps } from "svelte";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TabsListSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, TabsListSlots> & Omit<ComponentProps<typeof Part>, "children"> = $props();
</script>

<Part {...rest} data-slot="tabs-list">
  {@render children?.()}
  <TabsIndicator data-slot="tabs-indicator" />
</Part>
