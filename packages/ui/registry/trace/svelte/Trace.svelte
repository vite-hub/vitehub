<script lang="ts">
  import "../../core/vitehub.css";
  import "../trace.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TraceSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, TraceSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

<div {...rest} data-slot="trace">{@render children?.()}</div>
