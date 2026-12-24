<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TableBodySlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, TableBodySlots> & Omit<HTMLAttributes<HTMLTableSectionElement>, "children"> = $props();
</script>

<tbody {...rest} data-slot="table-body">{@render children?.()}</tbody>
