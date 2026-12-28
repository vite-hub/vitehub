<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TraceLineProps, TraceLineSlots } from "../types.ts";

  let { status, children, ...rest }: SvelteProps<TraceLineProps, NoEmits, TraceLineSlots> & Omit<HTMLAttributes<HTMLSpanElement>, "children"> = $props();
</script>

<span {...rest} data-slot="trace-line" data-status={status}>{@render children?.()}</span>
