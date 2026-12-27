<script lang="ts">
  import "../../core/vitehub.css";
  import "../table.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TableSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, TableSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

<div {...rest} data-slot="table-container">
  <table data-slot="table">{@render children?.()}</table>
</div>
