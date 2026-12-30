<script lang="ts">
  import { onMount } from "svelte";
  import { pastedFiles, sendsOnEnter } from "../core.ts";
  import { touchOnly } from "../files.ts";
  import { getPromptInput } from "./prompt.ts";

  let { maxlength }: { maxlength?: number } = $props();

  const context = getPromptInput();
  let touch = $state(false);
  onMount(() => {
    touch = touchOnly();
  });

  function onkeydown(event: KeyboardEvent) {
    if (!context || !sendsOnEnter(event)) return;
    event.preventDefault();
    if (context.status === "ready" && !context.disabled && !context.readonly) context.requestSubmit();
  }

  async function onpaste(event: ClipboardEvent) {
    const clipboard = event.clipboardData;
    if (!context?.takesFiles || !clipboard) return;
    const files = pastedFiles(clipboard);
    if (files.length > 0) await context.addFiles(files, () => event.preventDefault());
  }
</script>

{#if context}
  <textarea
    data-slot="prompt-input-textarea"
    aria-label={context.label}
    enterkeyhint={touch ? "enter" : "send"}
    placeholder={context.placeholder}
    aria-busy={context.readonly ? "true" : undefined}
    disabled={context.disabled}
    readonly={context.readonly}
    rows="1"
    {maxlength}
    bind:value={context.text}
    {onkeydown}
    {onpaste}
  ></textarea>
{/if}
