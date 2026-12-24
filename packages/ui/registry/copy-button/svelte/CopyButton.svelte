<script lang="ts">
  import "../../core/vitehub.css";
  import "../copy-button.css";
  import Check from "@lucide/svelte/icons/check";
  import Copy from "@lucide/svelte/icons/copy";
  import LoaderCircle from "@lucide/svelte/icons/loader-circle";
  import { Button } from "@ui-sdk/svelte/button";
  import type { Attachment } from "svelte/attachments";
  import type { HTMLAttributes } from "svelte/elements";
  import { announce, prepareAnnouncer } from "../../core/announce.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { MorphText, SwapIcon } from "../../motion/svelte/index.ts";
  import { createCopy, createCopyPreload } from "../core.ts";
  import type { CopyButtonEmits, CopyButtonProps, CopyButtonSlots } from "../types.ts";

  type Events = { onclick?: (event: MouseEvent) => unknown; onfocus?: (event: FocusEvent) => unknown; onpointerenter?: (event: PointerEvent) => unknown };

  let { value, label, copyLabel = "Copy", copiedLabel = "Copied", failedLabel = "Copy failed", variant = "ghost", size = "sm", duration = 2_000, preload = false, disabled = false, icon, "copied-icon": copiedIcon, children, onCopy, onError, onclick, onfocus, onpointerenter, ...rest }: SvelteProps<CopyButtonProps, CopyButtonEmits, CopyButtonSlots> & Omit<HTMLAttributes<HTMLElement>, "children" | keyof Events> & Events = $props();

  let copied = $state(false);
  let loading = $state(false);
  let element: HTMLElement | undefined;
  const copier = createCopy(() => duration, (state) => (copied = state.copied));
  const preloaded = createCopyPreload();
  $effect(() => {
    void value;
    return preloaded.reset;
  });
  const root: Attachment<HTMLElement> = (node) => {
    element = node;
    prepareAnnouncer(node);
    return copier.stop;
  };

  function startPreload() {
    if (preload) preloaded.start(value);
  }
  async function press() {
    let text = value;
    if (typeof text === "function") {
      const pending = preloaded.take(text);
      text = typeof pending === "string" ? pending : () => pending;
      loading = typeof pending !== "string";
    }
    const ok = await copier.copy(text);
    loading = false;
    announce(element, ok ? copiedLabel : failedLabel, duration);
    if (ok) onCopy?.();
    else onError?.();
  }
  const shown = $derived(loading ? "loading" : copied ? "copied" : "copy");
  const labelled = $derived(Boolean(label) || Boolean(children));
</script>

<Button
  {...rest}
  data-variant={variant}
  data-size={size}
  data-copied={copied ? "" : undefined}
  data-loading={loading ? "" : undefined}
  aria-label={labelled ? undefined : copyLabel}
  disabled={disabled || loading}
  onclick={(event: MouseEvent) => {
    onclick?.(event);
    void press();
  }}
  onfocus={(event: FocusEvent) => {
    onfocus?.(event);
    startPreload();
  }}
  onpointerenter={(event: PointerEvent) => {
    onpointerenter?.(event);
    startPreload();
  }}
  {@attach root}
>
  {#snippet render({ props: part, state, children: inner })}<button {...part} data-slot="copy-button">{@render inner?.(state)}</button>{/snippet}
  <SwapIcon name={shown} enter={shown === "copy" ? "blur" : "draw"}>
    {#snippet children({ name })}
      {#if name === "loading"}
        <LoaderCircle data-slot="copy-button-icon" data-copy-button-loader="" aria-hidden="true" />
      {:else if name === "copied"}
        {#if copiedIcon}{@render copiedIcon()}{:else}<Check data-slot="copy-button-icon" aria-hidden="true" />{/if}
      {:else if icon}
        {@render icon()}
      {:else}
        <Copy data-slot="copy-button-icon" aria-hidden="true" />
      {/if}
    {/snippet}
  </SwapIcon>
  {#if labelled}
    <span data-slot="copy-button-label">{#if children}{@render children()}{:else}<MorphText text={copied ? copiedLabel : label ?? ""} />{/if}</span>
  {/if}
</Button>
