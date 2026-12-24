<script lang="ts">
  import "../../core/vitehub.css";
  import "../dropdown-menu.css";
  import { Menu } from "@ui-sdk/svelte/menu";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { DropdownMenuEmits, DropdownMenuProps, DropdownMenuSlots } from "../types.ts";

  let { open = $bindable(), defaultOpen = false, onOpenChange, children }: SvelteProps<DropdownMenuProps, DropdownMenuEmits, DropdownMenuSlots> = $props();
</script>

<Menu bind:open defaultOpen={defaultOpen || undefined} {onOpenChange}>{@render children?.()}</Menu>
