<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TraceTitleSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, TraceTitleSlots> & Omit<HTMLAttributes<HTMLSpanElement>, "children"> = $props();
</script>

<span {...rest} data-slot="trace-title">{@render children?.()}</span>
