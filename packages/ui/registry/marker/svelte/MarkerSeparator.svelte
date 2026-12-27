<script lang="ts">
  import "../../core/vitehub.css";
  import "../marker.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { MarkerSeparatorSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, MarkerSeparatorSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

<div {...rest} data-slot="marker-separator">{@render children?.()}</div>
