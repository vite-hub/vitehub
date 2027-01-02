<script lang="ts">
  import { morphText } from "../../../src/motion/helpers/text.ts";
  import { untrack } from "svelte";
  import type { Snippet } from "svelte";
  import { createAttachmentKey } from "svelte/attachments";
  import type { Attachment } from "svelte/attachments";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { MorphTextProps, MorphTextSlots } from "../types.ts";

  let { text, render, ...rest }: SvelteProps<MorphTextProps, NoEmits, MorphTextSlots<Snippet>> & Omit<HTMLAttributes<HTMLElement>, "children"> = $props();

  const seed = untrack(() => text);
  const morph: Attachment<HTMLElement> = (element) => {
    const now = untrack(() => text);
    if (element.textContent !== now) element.textContent = now;
    $effect(() => morphText(element, text));
  };
</script>

{#snippet children()}{seed}{/snippet}

{#if render}{@render render({ props: { ...rest, "data-slot": "morph-text", [createAttachmentKey()]: morph }, children })}{:else}<span {...rest} data-slot="morph-text" {@attach morph}>{seed}</span>{/if}
