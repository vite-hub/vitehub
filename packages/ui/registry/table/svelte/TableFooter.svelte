<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TableFooterSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, TableFooterSlots> & Omit<HTMLAttributes<HTMLTableSectionElement>, "children"> = $props();
</script>

<tfoot {...rest} data-slot="table-footer">{@render children?.()}</tfoot>
