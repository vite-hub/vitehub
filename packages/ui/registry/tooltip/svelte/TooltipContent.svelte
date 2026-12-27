<script lang="ts">
  import { TooltipContent as Part } from "@ui-sdk/svelte/tooltip";
  import type { ComponentProps } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TooltipContentProps } from "../types.ts";

  let { side = "top", sideOffset = 6, ...rest }: SvelteProps<TooltipContentProps> & Omit<ComponentProps<typeof Part>, keyof TooltipContentProps> = $props();
</script>

<Part {...rest} data-slot="tooltip-content" {side} {sideOffset} />
