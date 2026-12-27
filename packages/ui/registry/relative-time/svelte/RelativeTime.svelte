<script module lang="ts">
  import type RelativeTimeTooltip from "./RelativeTimeTooltip.svelte";

  type TooltipComponent = typeof RelativeTimeTooltip;

  let loadedTooltip: TooltipComponent | undefined;
  let pendingTooltip: Promise<TooltipComponent> | undefined;

  function loadTooltip(): Promise<TooltipComponent> {
    return (pendingTooltip ??= import("./RelativeTimeTooltip.svelte").then(
      (module) => (loadedTooltip = module.default),
      (error) => {
        pendingTooltip = undefined;
        throw error;
      },
    ));
  }
</script>

<script lang="ts">
  import "../../core/vitehub.css";
  import "../relative-time.css";
  import { onMount } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import { relativeTimeView, watchSharedNow } from "../../../src/internal/relative-time-core.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { RelativeTimeProps } from "../types.ts";
  import { getRelativeNow } from "./context.ts";

  let { at, threshold = "3w", format = "long", locale = "en", plain = false, ...rest }: SvelteProps<RelativeTimeProps> & Omit<HTMLAttributes<HTMLTimeElement>, "children"> & { "data-slot"?: string } = $props();

  const provided = getRelativeNow();
  let mounted = $state(false);
  let shared: number | undefined = $state();
  let TooltipView = $state.raw<TooltipComponent | undefined>(loadedTooltip);
  onMount(() => {
    mounted = true;
    const stop = provided ? undefined : watchSharedNow((now) => (shared = now));
    return () => stop?.();
  });
  $effect(() => {
    if (!mounted || plain || TooltipView) return;
    let active = true;
    void loadTooltip().then(
      (component) => {
        if (active) TooltipView = component;
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  });
  const view = $derived(relativeTimeView({ at, threshold, format, locale, includeTip: mounted && !plain && TooltipView !== undefined }, provided?.() ?? shared, mounted));
  const time = $derived(view.time);
</script>

{#if !time}
  <time data-slot="relative-time" {...rest}>{String(at)}</time>
{:else if plain || !mounted || !TooltipView}
  <time data-slot="relative-time" {...rest} data-mode={time.mode} datetime={time.datetime}>{time.label}</time>
{:else}
  <TooltipView datetime={time.datetime} label={time.label} mode={time.mode} {rest} tip={view.tip} />
{/if}
