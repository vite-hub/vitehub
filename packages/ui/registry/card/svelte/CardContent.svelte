<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CardContentSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, CardContentSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

<div {...rest} data-slot="card-content">{@render children?.()}</div>
