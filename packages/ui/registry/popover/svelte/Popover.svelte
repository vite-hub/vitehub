<script lang="ts">
  import "../../core/vitehub.css";
  import "../popover.css";
  import { Popover as PopoverPart } from "@ui-sdk/svelte/popover";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { PopoverEmits, PopoverProps, PopoverSlots } from "../types.ts";

  let { open = $bindable(), defaultOpen = false, modal = false, onOpenChange, children }: SvelteProps<PopoverProps, PopoverEmits, PopoverSlots> = $props();
</script>

<PopoverPart bind:open defaultOpen={defaultOpen || undefined} modal={modal || undefined} {onOpenChange}>{@render children?.()}</PopoverPart>
