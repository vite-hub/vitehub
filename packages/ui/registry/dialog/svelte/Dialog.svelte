<script lang="ts">
  import "../../core/vitehub.css";
  import "../dialog.css";
  import { Dialog as DialogRoot } from "@ui-sdk/svelte/dialog";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { DialogEmits, DialogProps, DialogSlots } from "../types.ts";

  let { open = $bindable(), defaultOpen = false, onOpenChange, children }: SvelteProps<DialogProps, DialogEmits, DialogSlots> = $props();
</script>

<DialogRoot bind:open defaultOpen={defaultOpen || undefined} {onOpenChange}>{@render children?.()}</DialogRoot>
