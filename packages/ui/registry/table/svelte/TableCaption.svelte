<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { TableCaptionSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, TableCaptionSlots> & Omit<HTMLAttributes<HTMLElement>, "children"> = $props();
</script>

<caption {...rest} data-slot="table-caption">{@render children?.()}</caption>
