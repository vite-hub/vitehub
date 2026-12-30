<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { MarkerIconSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, MarkerIconSlots> & Omit<HTMLAttributes<HTMLSpanElement>, "children"> = $props();
</script>

<span {...rest} data-slot="marker-icon" aria-hidden="true">{@render children?.()}</span>
