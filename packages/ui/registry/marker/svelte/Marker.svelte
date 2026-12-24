<script lang="ts">
  import "../../core/vitehub.css";
  import "../marker.css";
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { MarkerProps, MarkerSlots } from "../types.ts";

  let { variant = "ghost", render, children, ...rest }: SvelteProps<MarkerProps, NoEmits, MarkerSlots<Snippet | undefined>> & Omit<HTMLAttributes<HTMLElement>, "children"> = $props();
  const part = $derived({ ...rest, "data-slot": "marker", "data-variant": variant });
</script>

{#if render}
  {@render render({ props: part, children })}
{:else}
  <div {...part}>{@render children?.()}</div>
{/if}
