<script lang="ts">
  import type { HTMLTdAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TableCellSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, TableCellSlots> & Omit<HTMLTdAttributes, "children"> = $props();
</script>

<td {...rest} data-slot="table-cell">{@render children?.()}</td>
