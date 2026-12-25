<script module lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { MessageScrollerPartSlots } from "../types.ts";

  export type MessageScrollerViewportProps = SvelteProps<NoEmits, NoEmits, MessageScrollerPartSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;
</script>

<script lang="ts">
  import { untrack } from "svelte";
  import { createAttachmentKey } from "svelte/attachments";
  import { chain, noAnchor, useScroller } from "./scroller.svelte.ts";

  let { render, children, ...rest }: MessageScrollerViewportProps = $props();

  const scroller = useScroller();
  const viewport = scroller.core.viewport();
  scroller.observe = viewport.observe;
  const attach = (node: Element) =>
    untrack(() => {
      viewport.setElement(node);
      const disconnect = viewport.connect();
      return () => {
        disconnect();
        viewport.setElement(null);
      };
    });
  const attachment = createAttachmentKey();
  const part = $derived({
    "aria-label": "Messages",
    role: "region",
    tabindex: 0,
    ...rest,
    "data-at-end": scroller.view.atEnd ? "" : undefined,
    "data-slot": "message-scroller-viewport",
    onkeydown: chain(rest.onkeydown, viewport.onKeydown),
    onpointerdown: chain(rest.onpointerdown, viewport.onPointerdown),
    onpointerup: chain(rest.onpointerup, viewport.onPointerup),
    onscroll: chain(rest.onscroll, viewport.onScroll),
    onwheel: chain(rest.onwheel, viewport.onWheel),
    style: noAnchor(rest.style),
    [attachment]: attach,
  });
</script>

{#if render}
  {@render render({ props: part, children: () => children })}
{:else}
  <div {...part}>{@render children?.()}</div>
{/if}
