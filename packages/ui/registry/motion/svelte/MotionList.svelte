<script lang="ts">
  import { createMotionList } from "../../../src/motion/list.ts";
  import type { Snippet } from "svelte";
  import { createAttachmentKey } from "svelte/attachments";
  import type { Attachment } from "svelte/attachments";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { MotionListProps, MotionListSlots } from "../types.ts";

  let { origin, target, render, children, ...rest }: SvelteProps<MotionListProps, NoEmits, MotionListSlots<Snippet>> & Omit<HTMLAttributes<HTMLElement>, "children"> = $props();

  const ghost = (node: Node) => node instanceof Element && node.hasAttribute("data-motion-ghost");
  const move: Attachment<HTMLElement> = (root) => {
    const list = createMotionList(root);
    let scrollFrame = 0;
    const cancelScroll = () => {
      if (!scrollFrame) return;
      cancelAnimationFrame(scrollFrame);
      scrollFrame = 0;
    };
    const measure = () => {
      cancelScroll();
      list.measure();
    };
    const onScroll = (event: Event) => {
      if (!(event.target instanceof Node) || (event.target !== document && !event.target.contains(root))) return;
      if (scrollFrame) return;
      scrollFrame = requestAnimationFrame(() => {
        scrollFrame = 0;
        list.measure();
      });
    };
    const changes = new MutationObserver((records) => {
      if (records.every((record) => [...record.addedNodes, ...record.removedNodes].every(ghost))) return;
      cancelScroll();
      list.play({ origin, target: target?.() });
      list.measure();
    });
    const sizes = new ResizeObserver(measure);
    changes.observe(root, { childList: true });
    sizes.observe(root);
    addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      cancelScroll();
      changes.disconnect();
      sizes.disconnect();
      removeEventListener("scroll", onScroll, { capture: true });
      list.destroy();
    };
  };
</script>

{#snippet items()}{@render children?.()}{/snippet}

{#if render}{@render render({ props: { ...rest, "data-slot": "motion-list", [createAttachmentKey()]: move }, children: items })}{:else}<div {...rest} data-slot="motion-list" {@attach move}>{@render children?.()}</div>{/if}
