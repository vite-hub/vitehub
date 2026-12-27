<script module lang="ts">
  import type { HTMLButtonAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { MessageScrollerButtonProps as MessageScrollerButtonContract, MessageScrollerButtonSlots } from "../types.ts";

  export type MessageScrollerButtonProps = SvelteProps<MessageScrollerButtonContract, NoEmits, MessageScrollerButtonSlots> & Omit<HTMLButtonAttributes, "children">;
</script>

<script lang="ts">
  import { chain, useScroller } from "./scroller.svelte.ts";

  let { behavior = "smooth", render, children, ...rest }: MessageScrollerButtonProps = $props();

  const { core } = useScroller();
  const button = core.button({ behavior: () => behavior });
  const active = $derived(button.active());
  const part = $derived({
    "aria-label": "Scroll to latest message",
    type: "button" as const,
    ...rest,
    onclick: chain(rest.onclick, button.press),
    "data-active": active ? "true" : "false",
    "data-slot": "message-scroller-button",
    hidden: active ? rest.hidden : true,
    inert: active ? undefined : true,
    tabindex: active ? rest.tabindex : -1,
  });
</script>

{#snippet body()}
  {#if children}{@render children({ scrollToEnd: core.scrollToEnd })}{:else}↓{/if}
{/snippet}

{#if render}
  {@render render({ props: part, children: () => body })}
{:else}
  <button {...part}>{@render body()}</button>
{/if}
