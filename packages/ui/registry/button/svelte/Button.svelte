<script lang="ts">
  import "../../core/vitehub.css";
  import "../button.css";
  import LoaderCircle from "@lucide/svelte/icons/loader-circle";
  import { Button as ButtonPart } from "@ui-sdk/svelte/button";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { ButtonProps, ButtonSlots } from "../types.ts";
  import { getButtonLink } from "./link.ts";

  let { variant = "outline", size = "md", type = "button", to, external, label, loading = false, disabled = false, icon, trailing, children, ...rest }: SvelteProps<ButtonProps, NoEmits, ButtonSlots> & Omit<HTMLAttributes<HTMLElement>, "children" | "onclick"> & { onclick?: (event: MouseEvent) => unknown } = $props();
  const Link = getButtonLink();
  const part = $derived({ ...rest, "data-slot": "button", "data-variant": variant, "data-size": size, "data-loading": loading ? "" : undefined, "aria-busy": loading ? true : undefined });
</script>

{#snippet content()}
  {#if loading}<LoaderCircle data-slot="button-spinner" aria-hidden="true" />{:else}{@render icon?.()}{/if}
  {#if children}{@render children()}{:else}{label}{/if}
  {@render trailing?.()}
{/snippet}

{#if !to || disabled || loading}
  <ButtonPart {...part} {type} disabled={disabled || loading}>{@render content()}</ButtonPart>
{:else if Link}
  <Link {...part} {to} {external}>{@render content()}</Link>
{:else}
  <a {...part} href={to}>{@render content()}</a>
{/if}
