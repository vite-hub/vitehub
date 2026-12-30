<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TableHeaderSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, TableHeaderSlots> & Omit<HTMLAttributes<HTMLTableSectionElement>, "children"> = $props();
</script>

<thead {...rest} data-slot="table-header">{@render children?.()}</thead>
