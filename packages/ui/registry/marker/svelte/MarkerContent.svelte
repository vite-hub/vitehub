<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { MarkerContentSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, MarkerContentSlots> & Omit<HTMLAttributes<HTMLSpanElement>, "children"> = $props();
</script>

<span {...rest} data-slot="marker-content">{@render children?.()}</span>
