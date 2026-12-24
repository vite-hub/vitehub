<script lang="ts">
  import "../../core/vitehub.css";
  import "../sheet.css";
  import { Drawer } from "@ui-sdk/svelte/drawer";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { SheetEmits, SheetProps, SheetSlots } from "../types.ts";

  let { open = $bindable(), defaultOpen = false, side = "right", onOpenChange, children }: SvelteProps<SheetProps, SheetEmits, SheetSlots> = $props();
</script>

<Drawer bind:open defaultOpen={defaultOpen || undefined} {side} {onOpenChange}>{@render children?.()}</Drawer>
