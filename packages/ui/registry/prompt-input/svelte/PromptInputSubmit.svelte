<script lang="ts">
  import ArrowUp from "@lucide/svelte/icons/arrow-up";
  import LoaderCircle from "@lucide/svelte/icons/loader-circle";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import Square from "@lucide/svelte/icons/square";
  import type { HTMLButtonAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { submitView } from "../core.ts";
  import type { PromptInputSubmitProps, PromptInputSubmitSlots } from "../types.ts";
  import { getPromptInput } from "./prompt.ts";

  let { disabled = false, onclick, children, ...rest }: SvelteProps<PromptInputSubmitProps, NoEmits, PromptInputSubmitSlots> & Omit<HTMLButtonAttributes, "children" | "disabled"> = $props();

  const context = getPromptInput();
  const view = $derived(context && submitView(context));
</script>

{#if context && view}
  <span data-slot="prompt-input-spacer"></span>
  <button
    {...rest}
    type="button"
    data-slot="prompt-input-submit"
    data-status={context.status}
    data-variant={view.variant}
    data-loading={view.loading ? "" : undefined}
    aria-label={view.label}
    disabled={disabled || view.inactive || view.loading}
    onclick={(event) => {
      onclick?.(event);
      context.press();
    }}
  >
    {#if children}
      {@render children({ canSubmit: context.canSubmit, preparing: context.preparing, status: context.status })}
    {:else if view.loading}
      <LoaderCircle class="vh-prompt-input-spinner" data-slot="prompt-input-submit-icon" aria-hidden="true" />
    {:else if context.status === "ready"}
      <ArrowUp data-slot="prompt-input-submit-icon" aria-hidden="true" />
    {:else if context.status === "error"}
      <RefreshCw data-slot="prompt-input-submit-icon" aria-hidden="true" />
    {:else}
      <Square data-slot="prompt-input-submit-icon" aria-hidden="true" />
    {/if}
  </button>
{/if}
