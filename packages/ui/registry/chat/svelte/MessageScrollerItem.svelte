<script module lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { MessageScrollerItemProps as MessageScrollerItemContract, MessageScrollerPartSlots } from "../types.ts";

  export type MessageScrollerItemProps = SvelteProps<MessageScrollerItemContract, NoEmits, MessageScrollerPartSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;
</script>

<script lang="ts">
  import { untrack } from "svelte";
  import { createAttachmentKey } from "svelte/attachments";
  import { noAnchor, useScroller } from "./scroller.svelte.ts";

  let { messageId, scrollAnchor = false, render, children, ...rest }: MessageScrollerItemProps = $props();

  const item = useScroller().core.item({ messageId: () => messageId, scrollAnchor: () => scrollAnchor });
  const attach = (node: Element) =>
    untrack(() => {
      item.setElement(node);
      const disconnect = item.connect();
      return () => {
        disconnect();
        item.setElement(null);
      };
    });
  const attachment = createAttachmentKey();
  const part = $derived({ ...rest, "data-message-id": messageId, "data-slot": "message-scroller-item", style: noAnchor(rest.style), [attachment]: attach });
</script>

{#if render}
  {@render render({ props: part, children: () => children })}
{:else}
  <div {...part}>{@render children?.()}</div>
{/if}
