<script lang="ts">
  import Circle from "@lucide/svelte/icons/circle";
  import CircleCheck from "@lucide/svelte/icons/circle-check";
  import CircleDashed from "@lucide/svelte/icons/circle-dashed";
  import CircleMinus from "@lucide/svelte/icons/circle-minus";
  import CircleX from "@lucide/svelte/icons/circle-x";
  import type { Component, Snippet } from "svelte";
  import { TraceDescription, TraceIcon, TraceLine, TraceTitle } from "../../trace/svelte/index.ts";
  import { describeStatus, lineStatus } from "../format.ts";

  let { item, children }: { item: { status: string; durationMs?: number }; children: Snippet } = $props();

  const icons: Record<string, Component> = { cancelled: CircleMinus, completed: CircleCheck, failed: CircleX, running: CircleDashed };
  const Icon = $derived(Object.hasOwn(icons, item.status) ? icons[item.status]! : Circle);
</script>

<TraceLine status={lineStatus(item.status)}>
  <TraceIcon><Icon /></TraceIcon>
  <TraceTitle>{@render children()}</TraceTitle>
  <TraceDescription>{describeStatus(item.status, item.durationMs)}</TraceDescription>
</TraceLine>
