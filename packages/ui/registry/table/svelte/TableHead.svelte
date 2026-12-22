<script lang="ts">
  import type { HTMLThAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TableHeadSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, TableHeadSlots> & Omit<HTMLThAttributes, "children"> = $props();
</script>

<th {...rest} data-slot="table-head" scope="col">{@render children?.()}</th>
