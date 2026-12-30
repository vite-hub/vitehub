<script lang="ts">
  import { TooltipTrigger } from "@ui-sdk/svelte/tooltip";
  import type { HTMLAttributes } from "svelte/elements";
  import { Tooltip } from "../../tooltip/svelte/index.ts";

  let { datetime, label, mode, tip, rest }: {
    datetime: string;
    label: string;
    mode: string;
    tip: string | undefined;
    rest: Omit<HTMLAttributes<HTMLTimeElement>, "children"> & { "data-slot"?: string };
  } = $props();

  const trigger = (part: Record<string, unknown>) => {
    if (!tip) return rest;
    const { type: _type, ...kept } = part;
    return { ...kept, ...rest };
  };
</script>

<Tooltip label={tip}>
  <TooltipTrigger>
    {#snippet render({ props: part, state, children: inner })}<time {...trigger(part)} data-mode={mode} data-slot={rest["data-slot"] ?? "relative-time"} {datetime}>{@render inner?.(state)}</time>{/snippet}
    {label}
  </TooltipTrigger>
</Tooltip>
