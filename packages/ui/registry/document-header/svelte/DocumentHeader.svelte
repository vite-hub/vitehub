<script lang="ts">
  import "../../core/vitehub.css";
  import "../document-header.css";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { DocumentHeaderEmits, DocumentHeaderProps, DocumentHeaderSlots } from "../types.ts";

  let { title, expanded, defaultExpanded = false, moreLabel = "See more", lessLabel = "See less", onExpandedChange, eyebrow, actions, more, children, ...rest }: Omit<SvelteProps<DocumentHeaderProps, DocumentHeaderEmits, DocumentHeaderSlots>, "title"> & { title?: string | Snippet } & Omit<HTMLAttributes<HTMLElement>, "children" | "title"> = $props();

  const moreId = $props.id();
  let local = $state(defaultExpanded);
  const isExpanded = $derived(expanded ?? local);
  const defaultWordPair = $derived(moreLabel === "See more" && lessLabel === "See less");

  function toggle() {
    const next = !isExpanded;
    local = next;
    onExpandedChange?.(next);
  }
</script>

<header {...rest} data-slot="document-header" data-expanded={isExpanded ? "" : undefined}>
  {#if eyebrow}
    <div data-slot="document-header-eyebrow">{@render eyebrow()}</div>
  {/if}
  <div data-slot="document-header-top">
    {#if title}
      <div data-slot="document-header-heading">
        {#if typeof title === "string"}<h1 data-slot="document-header-title">{title}</h1>{:else}{@render title()}{/if}
      </div>
    {/if}
    {#if actions || more}
      <div data-slot="document-header-actions">
        {#if more}
          <button type="button" data-slot="document-header-toggle" aria-controls={moreId} aria-expanded={isExpanded ? "true" : "false"} onclick={toggle}>
            {#if defaultWordPair}
              <span>
                See <span data-slot="document-header-toggle-word">
                  <span aria-hidden={isExpanded ? "true" : undefined}>more</span>
                  <span aria-hidden={!isExpanded ? "true" : undefined}>less</span>
                </span>
              </span>
            {:else}
              <span>{isExpanded ? lessLabel : moreLabel}</span>
            {/if}
            <ChevronDown data-slot="document-header-toggle-icon" aria-hidden="true" />
          </button>
        {/if}
        {@render actions?.()}
      </div>
    {/if}
  </div>
  {#if children || more}
    <dl data-slot="document-header-meta">
      {#if children}
        <div data-slot="document-header-primary">{@render children()}</div>
      {/if}
      {#if more}
        <div id={moreId} data-slot="document-header-more" inert={!isExpanded}>
          <div data-slot="document-header-more-inner">{@render more()}</div>
        </div>
      {/if}
    </dl>
  {/if}
</header>
