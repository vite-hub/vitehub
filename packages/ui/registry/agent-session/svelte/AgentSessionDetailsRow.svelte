<script module lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { AgentSessionDetailsRowProps as Props, AgentSessionDetailsRowSlots } from "../types.ts";

  export type AgentSessionDetailsRowProps = Omit<SvelteProps<Props, NoEmits, Omit<AgentSessionDetailsRowSlots, "value">>, "value"> & { value?: string | number | Snippet } & Omit<HTMLAttributes<HTMLElement>, "children" | "title">;
</script>

<script lang="ts">
  let { label, value, href, tone = "neutral", title, icon, children, ...rest }: AgentSessionDetailsRowProps = $props();

  const interactive = $derived(Boolean(href || rest.onclick));
  const tag = $derived(href ? "a" : interactive ? "button" : "div");
</script>

<svelte:element
  this={tag}
  {...rest}
  data-slot="agent-session-details-row"
  data-interactive={interactive ? "" : undefined}
  data-tone={tone === "neutral" ? undefined : tone}
  {href}
  type={tag === "button" ? "button" : undefined}
  {title}
>
  {#if icon}<span data-slot="agent-session-row-icon" aria-hidden="true">{@render icon()}</span>{/if}
  <span data-slot="agent-session-row-label">{#if children}{@render children()}{:else}{label}{/if}</span>
  {#if value !== undefined}<span data-slot="agent-session-row-value">{#if typeof value === "function"}{@render value()}{:else}{value}{/if}</span>{/if}
</svelte:element>
