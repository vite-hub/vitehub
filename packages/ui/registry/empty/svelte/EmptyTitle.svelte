<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { EmptyTitleSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, EmptyTitleSlots> & Omit<HTMLAttributes<HTMLHeadingElement>, "children"> = $props();
</script>

<h3 {...rest} data-slot="empty-title">{@render children?.()}</h3>
