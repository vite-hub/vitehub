<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TableRowSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, TableRowSlots> & Omit<HTMLAttributes<HTMLTableRowElement>, "children"> = $props();
</script>

<tr {...rest} data-slot="table-row">{@render children?.()}</tr>
