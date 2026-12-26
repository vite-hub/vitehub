<script module lang="ts">
  type Color = "primary" | "secondary" | "success" | "info" | "warning" | "error" | "neutral";
  type Variant = "solid" | "outline" | "soft" | "subtle" | "ghost" | "link";

  function variantOf(color: Color, variant: Variant): string | undefined {
    if (variant === "ghost" || variant === "link") return variant;
    if (color === "error") return "destructive";
    if (variant === "soft" || variant === "subtle") return "soft";
    return variant === "solid" ? "solid" : undefined;
  }
</script>

<script lang="ts">
  import { Button as ButtonPart } from "@ui-sdk/svelte/button";
  import type { Snippet } from "svelte";
  import type { HTMLAnchorAttributes, HTMLButtonAttributes } from "svelte/elements";
  import CommentIcon from "./CommentIcon.svelte";

  let { color = "primary", external: _external, icon, label, loading = false, rel, size = "md", square: _square, target, to, variant = "solid", type = "button", disabled = false, onclick, children, "data-slot": part, ...rest }: Omit<HTMLButtonAttributes, "color" | "onclick" | "children" | "type"> & {
    type?: "button" | "submit" | "reset";
    onclick?: (event: MouseEvent) => unknown;
    color?: Color;
    "data-slot"?: string;
    external?: boolean;
    icon?: string;
    label?: string;
    loading?: boolean;
    rel?: string;
    size?: string;
    square?: boolean;
    target?: string;
    to?: string;
    variant?: Variant;
    children?: Snippet;
  } = $props();

  const leading = $derived(loading ? "i-lucide-loader-circle" : icon);
  // SAFETY: the rest props come from a button's props, and an anchor takes the same global attributes.
  const anchor = $derived(rest as HTMLAnchorAttributes);
</script>

{#snippet content()}
  {#if leading}<CommentIcon data-slot={loading ? "spinner" : undefined} name={leading} />{/if}
  {#if children}{@render children()}{:else if label}<span>{label}</span>{/if}
{/snippet}

{#if to}
  <a {...anchor} aria-busy={loading ? "true" : rest["aria-busy"]} data-part={part} data-size={size} data-slot="button" data-variant={variantOf(color, variant)} href={to} {rel} {target}>{@render content()}</a>
{:else}
  <ButtonPart
    {...rest}
    aria-busy={loading ? "true" : rest["aria-busy"]}
    data-part={part}
    data-size={size}
    data-slot="button"
    data-variant={variantOf(color, variant)}
    disabled={disabled || loading}
    {onclick}
    {type}
  >
    {@render content()}
  </ButtonPart>
{/if}
