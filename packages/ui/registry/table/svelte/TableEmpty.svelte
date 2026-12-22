<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TableEmptyProps, TableEmptySlots } from "../types.ts";

  let { colspan = 1, label = "No results.", children, ...rest }: SvelteProps<TableEmptyProps, NoEmits, TableEmptySlots> & Omit<HTMLAttributes<HTMLTableRowElement>, "children"> = $props();
</script>

<tr {...rest} data-slot="table-empty">
  <td {colspan}>{#if children}{@render children()}{:else}{label}{/if}</td>
</tr>
