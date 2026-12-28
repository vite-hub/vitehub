<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { AlertActionsSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, AlertActionsSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

<div {...rest} data-slot="alert-actions">{@render children?.()}</div>
