<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { BubbleContentSlots } from "../types.ts";

  let { render, children, ...rest }: SvelteProps<NoEmits, NoEmits, BubbleContentSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
</script>

{#if render}
  {@render render({ props: { ...rest, "data-slot": "bubble-content" }, children: () => children })}
{:else}
  <div {...rest} data-slot="bubble-content">{@render children?.()}</div>
{/if}
