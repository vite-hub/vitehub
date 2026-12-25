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
  import type { HTMLButtonAttributes } from "svelte/elements";
  import CommentIcon from "./CommentIcon.svelte";

  let { color = "primary", icon, label, loading = false, size = "md", variant = "solid", type = "button", disabled = false, onclick, children, ...rest }: Omit<HTMLButtonAttributes, "color" | "onclick" | "children" | "type"> & {
    type?: "button" | "submit" | "reset";
    onclick?: (event: MouseEvent) => unknown;
    color?: Color;
    icon?: string;
    label?: string;
    loading?: boolean;
    size?: string;
    variant?: Variant;
    children?: Snippet;
  } = $props();

  const leading = $derived(loading ? "i-lucide-loader-circle" : icon);
</script>

<ButtonPart
  {...rest}
  aria-busy={loading ? "true" : rest["aria-busy"]}
  data-size={size}
  data-slot="button"
  data-variant={variantOf(color, variant)}
  disabled={disabled || loading}
  {onclick}
  {type}
>
  {#if leading}<CommentIcon data-slot={loading ? "spinner" : undefined} name={leading} />{/if}
  {#if children}{@render children()}{:else if label}<span>{label}</span>{/if}
</ButtonPart>
