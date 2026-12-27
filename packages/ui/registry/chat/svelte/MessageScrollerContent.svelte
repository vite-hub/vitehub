<script module lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { NoEmits } from "../../core/contract.ts";
  import type { MessageScrollerContentProps as MessageScrollerContentContract, MessageScrollerPartSlots } from "../types.ts";

  export type MessageScrollerContentProps = SvelteProps<MessageScrollerContentContract, NoEmits, MessageScrollerPartSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;
</script>

<script lang="ts">
  import { untrack } from "svelte";
  import { createAttachmentKey } from "svelte/attachments";
  import { useScroller } from "./scroller.svelte.ts";

  let { items = [], jumpOnPrepend = false, render, children, ...rest }: MessageScrollerContentProps = $props();

  const scroller = useScroller();
  const content = scroller.core.content({ items: () => items, jumpOnPrepend: () => jumpOnPrepend });
  const attach = (node: Element) =>
    untrack(() => {
      content.setElement(node);
      content.connect();
      scroller.observe();
      return () => content.setElement(null);
    });
  const attachment = createAttachmentKey();
  const part = $derived({ "aria-relevant": "additions text" as const, role: "log", ...rest, "data-slot": "message-scroller-content", [attachment]: attach });

  $effect.pre(() => {
    void items[0];
    untrack(content.measure);
  });
  $effect(() => {
    void items[0];
    untrack(content.rendered);
  });
</script>

{#if render}
  {@render render({ props: part, children: () => children })}
{:else}
  <div {...part}>{@render children?.()}</div>
{/if}
