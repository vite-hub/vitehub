<script lang="ts">
  import Plus from "@lucide/svelte/icons/plus";
  import type { HTMLButtonAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { openFilePicker } from "../core.ts";
  import type { PromptInputAttachProps, PromptInputAttachSlots } from "../types.ts";
  import { getPromptInput } from "./prompt.ts";

  let { variant = "outline", disabled = false, label = "Add attachment", onclick, children, ...rest }: SvelteProps<PromptInputAttachProps, NoEmits, PromptInputAttachSlots> & Omit<HTMLButtonAttributes, "children" | "disabled"> = $props();

  const context = getPromptInput();
  let input = $state<HTMLInputElement>();
  const locked = $derived(disabled || (context?.disabled ?? true));
  $effect(() => (disabled ? undefined : context?.addAttach()));

  async function onchange(event: Event & { currentTarget: HTMLInputElement }) {
    const target = event.currentTarget;
    await context?.addFiles(target.files ?? []);
    target.value = "";
  }
</script>

{#if context}
  <input bind:this={input} type="file" data-slot="visually-hidden" tabindex="-1" accept={context.accept} aria-label={label} disabled={locked} multiple={!context.single} {onchange}>
  <button
    {...rest}
    type="button"
    data-slot="prompt-input-attach"
    data-variant={variant}
    aria-label={label}
    disabled={locked}
    onclick={(event) => {
      onclick?.(event);
      if (input && !locked) openFilePicker(input, event.isTrusted);
    }}
  >
    {#if children}{@render children()}{:else}<Plus data-slot="prompt-input-attach-icon" aria-hidden="true" />{/if}
  </button>
{/if}
