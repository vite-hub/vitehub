<script lang="ts">
  import "../motion.css";
  import { rollNumber } from "@vite-hub/ui/motion";
  import { untrack } from "svelte";
  import type { Snippet } from "svelte";
  import { createAttachmentKey } from "svelte/attachments";
  import type { Attachment } from "svelte/attachments";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { RollNumberProps, RollNumberSlots } from "../types.ts";

  let { value, format, text, render, ...rest }: SvelteProps<RollNumberProps, NoEmits, RollNumberSlots<Snippet>> & Omit<HTMLAttributes<HTMLElement>, "children"> = $props();

  const show = (next: number) => text ?? (format ?? String)(next);
  const seed = untrack(() => show(value));
  const roll: Attachment<HTMLElement> = (element) => {
    const now = untrack(() => show(value));
    if (element.textContent !== now) element.textContent = now;
    $effect(() => rollNumber(element, value, show));
  };
</script>

{#snippet children()}{seed}{/snippet}

{#if render}{@render render({ props: { ...rest, "data-slot": "roll-number", [createAttachmentKey()]: roll }, children })}{:else}<span {...rest} data-slot="roll-number" {@attach roll}>{seed}</span>{/if}
