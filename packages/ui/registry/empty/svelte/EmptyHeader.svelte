<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { EmptyHeaderSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, EmptyHeaderSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

<div {...rest} data-slot="empty-header">{@render children?.()}</div>
