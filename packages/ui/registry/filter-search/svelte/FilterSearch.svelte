<script lang="ts">
  import "../../core/vitehub.css";
  import "../filter-search.css";
  import LoaderCircle from "@lucide/svelte/icons/loader-circle";
  import X from "@lucide/svelte/icons/x";
  import type { HTMLAttributes } from "svelte/elements";
  import { choicesErrorMessage, choicesFieldAria, choicesFieldKeydown, choicesStateAttributes, choicesStatusMessage, clearChoices, writeChoicesText } from "../../../src/internal/choices-input-core.ts";
  import type { ChoicesInputModel } from "../../../src/internal/choices-input-core.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { FilterSearchOptions, FilterSearchSlots } from "../types.ts";

  let { choices, label = "Search", clearLabel = "Clear", placeholder, size = "md", leading, trailing, "loading-icon": loadingIcon, "clear-icon": clearIcon, error, ...rest }: SvelteProps<FilterSearchOptions & { choices: ChoicesInputModel }, Record<never, never>, FilterSearchSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();

  const errorId = $props.id();
  let input: HTMLInputElement | undefined = $state();
  const part = (slot: string) => choicesStateAttributes(slot, choices);

  function retry() {
    input?.focus();
    void choices.submit();
  }
</script>

<div {...rest} {...part("filter-search")} data-size={size}>
  <div data-slot="filter-search-control" data-leading={leading ? "" : undefined}>
    <input
      bind:this={input}
      autocomplete="off"
      {...choicesFieldAria(choices.status, { errorId, label })}
      {...part("filter-search-input")}
      enterkeyhint="search"
      spellcheck={false}
      type="text"
      value={choices.text}
      {placeholder}
      oninput={(event) => writeChoicesText(choices, event.currentTarget.value)}
      onkeydown={(event) => choicesFieldKeydown(choices, event)}
    />
    {#if leading}<span data-slot="filter-search-leading">{@render leading()}</span>{/if}
    <span data-slot="filter-search-trailing">
      {#if choices.status === "thinking"}
        {#if loadingIcon}{@render loadingIcon()}{:else}<LoaderCircle data-slot="filter-search-spinner" aria-hidden="true" />{/if}
      {:else if choices.text !== ""}
        <button aria-label={clearLabel} {...part("filter-search-clear")} type="button" onclick={() => clearChoices(choices)}>
          {#if clearIcon}{@render clearIcon()}{:else}<X aria-hidden="true" />{/if}
        </button>
      {/if}
      {@render trailing?.()}
    </span>
  </div>
  <div aria-atomic="true" aria-live="polite" {...part("filter-search-status")} role="status">{choicesStatusMessage(choices)}</div>
  {#if choices.status === "error"}
    <div data-slot="filter-search-recovery">
      <p id={errorId} {...part("filter-search-error")}>{#if error}{@render error({ error: choices.error })}{:else}{choicesErrorMessage(choices.error)}{/if}</p>
      {#if !error}<button type="button" onclick={retry}>Retry search</button>{/if}
    </div>
  {/if}
</div>
