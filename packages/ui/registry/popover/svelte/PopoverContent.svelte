<script lang="ts">
  import { PopoverContent as Part } from "@ui-sdk/svelte/popover";
  import type { ComponentProps } from "svelte";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { PopoverContentProps } from "../types.ts";

  let { side = "bottom", align = "center", sideOffset = 8, collisionPadding = 8, ...rest }: SvelteProps<PopoverContentProps> & Omit<ComponentProps<typeof Part>, keyof PopoverContentProps> = $props();
</script>

<Part {...rest} {side} {align} {sideOffset} {collisionPadding} />
