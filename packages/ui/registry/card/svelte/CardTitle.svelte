<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { CardTitleSlots } from "../types.ts";

  let { children, ...rest }: SvelteProps<NoEmits, NoEmits, CardTitleSlots> & Omit<HTMLAttributes<HTMLHeadingElement>, "children"> = $props();
</script>

<h3 {...rest} data-slot="card-title">{@render children?.()}</h3>
