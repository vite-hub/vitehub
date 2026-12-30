<script lang="ts">
  import { TooltipTrigger } from "@ui-sdk/svelte/tooltip";
  import type { Snippet } from "svelte";
  import { Tooltip } from "../../tooltip/svelte/index.ts";
  import type { BrowserFrameButtonProps } from "../types.ts";

  let { label, href, pressed, loading = false, onclick, children }: BrowserFrameButtonProps & { onclick?: () => void; children: Snippet } = $props();
</script>

<Tooltip {label}>
  <TooltipTrigger>
    {#snippet render({ props: part, state, children: inner })}
      {#if href}
        <a {...part} type={undefined} aria-label={label} data-slot="browser-frame-button" {href} rel="noopener" target="_blank">{@render inner?.(state)}</a>
      {:else}
        <button
          {...part}
          aria-busy={loading ? "true" : undefined}
          aria-label={label}
          aria-pressed={pressed === undefined ? undefined : pressed ? "true" : "false"}
          data-slot="browser-frame-button"
          aria-disabled={loading ? "true" : undefined}
          type="button"
          {onclick}
        >{@render inner?.(state)}</button>
      {/if}
    {/snippet}
    {@render children()}
  </TooltipTrigger>
</Tooltip>
