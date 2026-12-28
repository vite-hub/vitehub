<script lang="ts">
  import { MenuSub } from "@ui-sdk/svelte/menu";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { DropdownMenuSubEmits, DropdownMenuSubProps, DropdownMenuSubSlots } from "../types.ts";

  let { open = $bindable(), defaultOpen = false, onOpenChange, children }: SvelteProps<DropdownMenuSubProps, DropdownMenuSubEmits, DropdownMenuSubSlots> = $props();
</script>

<MenuSub bind:open defaultOpen={defaultOpen || undefined} {onOpenChange}>{@render children?.()}</MenuSub>
