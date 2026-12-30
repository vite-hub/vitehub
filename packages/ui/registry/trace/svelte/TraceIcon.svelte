<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TraceIconSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, TraceIconSlots> & Omit<HTMLAttributes<HTMLSpanElement>, "children"> = $props();
</script>

<span {...rest} data-slot="trace-icon" aria-hidden="true">{@render children?.()}</span>
