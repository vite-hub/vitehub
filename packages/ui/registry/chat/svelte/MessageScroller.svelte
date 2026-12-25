<script module lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { MessageScrollerProps as MessageScrollerContract, MessageScrollerSlots } from "../types.ts";

  export type MessageScrollerProps = SvelteProps<MessageScrollerContract, NoEmits, MessageScrollerSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;
</script>

<script lang="ts">
  import { untrack } from "svelte";
  import "../../core/vitehub.css";
  import "../chat.css";
  import { provideMessageScroller } from "./scroller.svelte.ts";

  let { manualScroll = false, defaultScrollPosition = "end", edgeThreshold = 8, previousItemPeek = 64, render, children, ...rest }: MessageScrollerProps = $props();

  const scroller = provideMessageScroller({
    defaultScrollPosition: () => defaultScrollPosition,
    edgeThreshold: () => edgeThreshold,
    manualScroll: () => manualScroll,
    previousItemPeek: () => previousItemPeek,
  });
  $effect(() => {
    void edgeThreshold;
    untrack(scroller.core.refresh);
  });
  const scope = {
    get atEnd() {
      return scroller.view.atEnd;
    },
    get isScrollable() {
      return scroller.view.isScrollable;
    },
    scrollToEnd: scroller.core.scrollToEnd,
    scrollToMessage: scroller.core.scrollToMessage,
  };
  const part = $derived({ ...rest, "data-slot": "message-scroller" });
</script>

{#snippet body()}{@render children?.(scope)}{/snippet}

{#if render}
  {@render render({ props: part, children: () => body })}
{:else}
  <div {...part}>{@render body()}</div>
{/if}
