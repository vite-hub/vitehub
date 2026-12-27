<script lang="ts">
  import "../../core/vitehub.css";
  import "../relative-time.css";
  import { TooltipTrigger } from "@ui-sdk/svelte/tooltip";
  import { onMount } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import { relativeTimeView, watchSharedNow } from "../../../src/internal/relative-time-core.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { Tooltip } from "../../tooltip/svelte/index.ts";
  import type { RelativeTimeProps } from "../types.ts";
  import { getRelativeNow } from "./context.ts";

  let { at, threshold = "3w", format = "long", locale = "en", plain = false, ...rest }: SvelteProps<RelativeTimeProps> & Omit<HTMLAttributes<HTMLTimeElement>, "children"> & { "data-slot"?: string } = $props();

  const provided = getRelativeNow();
  let mounted = $state(false);
  let shared: number | undefined = $state();
  onMount(() => {
    mounted = true;
    if (!provided) return watchSharedNow((now) => (shared = now));
  });
  const view = $derived(relativeTimeView({ at, threshold, format, locale, includeTip: !plain }, provided?.() ?? shared, mounted));
  const time = $derived(view.time);
  const trigger = (part: Record<string, unknown>) => {
    if (!view.tip) return rest;
    const { type: _type, ...kept } = part;
    return { ...kept, ...rest };
  };
</script>

{#if !time}
  <time data-slot="relative-time" {...rest}>{String(at)}</time>
{:else if plain}
  <time data-slot="relative-time" {...rest} data-mode={time.mode} datetime={time.datetime}>{time.label}</time>
{:else}
  <Tooltip label={view.tip}>
    <TooltipTrigger>
      {#snippet render({ props: part, state, children: inner })}<time {...trigger(part)} data-mode={time.mode} data-slot={rest["data-slot"] ?? "relative-time"} datetime={time.datetime}>{@render inner?.(state)}</time>{/snippet}
      {time.label}
    </TooltipTrigger>
  </Tooltip>
{/if}
