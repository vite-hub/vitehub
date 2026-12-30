<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { AlertContentSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, AlertContentSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

<div {...rest} data-slot="alert-content">{@render children?.()}</div>
