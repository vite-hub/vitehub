<script lang="ts" generics="Run extends TraceRunData">
  import "../../core/vitehub.css";
  import "../trace-run.css";
  import Circle from "@lucide/svelte/icons/circle";
  import CircleCheck from "@lucide/svelte/icons/circle-check";
  import CircleDashed from "@lucide/svelte/icons/circle-dashed";
  import CircleMinus from "@lucide/svelte/icons/circle-minus";
  import CircleX from "@lucide/svelte/icons/circle-x";
  import type { Component } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import { payloadText } from "../../../../internal/src/payload-text.ts";
  import { CodeBlock, CodeBlockContent } from "../../code-block/svelte/index.ts";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceDescription, TraceIcon, TraceLine, TraceTitle } from "../../trace/svelte/index.ts";
  import { attributesOf, describeStatus, lineStatus } from "../format.ts";
  import type { TraceRunData, TraceRunProps, TraceRunSlots } from "../types.ts";

  let { run, defaultOpen = false, title, step, ...rest }: SvelteProps<TraceRunProps<Run>, NoEmits, TraceRunSlots<Run>> & Omit<HTMLAttributes<HTMLDivElement>, "children" | "title"> = $props();

  const icons: Record<string, Component> = { cancelled: CircleMinus, completed: CircleCheck, failed: CircleX, running: CircleDashed };
  const iconOf = (status: string) => (Object.hasOwn(icons, status) ? icons[status]! : Circle);
</script>

{#snippet statusLine(item: { status: string; durationMs?: number }, name?: string)}
  {@const Icon = iconOf(item.status)}
  <TraceLine status={lineStatus(item.status)}>
    <TraceIcon><Icon /></TraceIcon>
    <TraceTitle>{#if name !== undefined}{name}{:else if title}{@render title({ run })}{:else}Trace {run.id}{/if}</TraceTitle>
    <TraceDescription>{describeStatus(item.status, item.durationMs)}</TraceDescription>
  </TraceLine>
{/snippet}

<div {...rest} data-slot="trace-run" data-run-status={run.status}>
  <TraceCollapsible {defaultOpen}>
    <TraceCollapsibleTrigger>{@render statusLine(run)}</TraceCollapsibleTrigger>
    <TraceCollapsibleContent>
      {#if run.steps.length === 0}
        <TraceLine status="pending"><TraceTitle>No steps recorded.</TraceTitle></TraceLine>
      {:else}
        <Trace>
          {#each run.steps as item (item.id)}
            {@const attributes = attributesOf(item)}
            {#if step}
              <div aria-label={item.name} data-trace-step={item.status} role="group">{@render step({ step: item })}</div>
            {:else if attributes}
              <TraceCollapsible aria-label={item.name} data-trace-step={item.status} role="group">
                <TraceCollapsibleTrigger>{@render statusLine(item, item.name)}</TraceCollapsibleTrigger>
                <TraceCollapsibleContent>
                  <CodeBlock size="sm"><CodeBlockContent wrap>{payloadText(attributes)}</CodeBlockContent></CodeBlock>
                </TraceCollapsibleContent>
              </TraceCollapsible>
            {:else}
              <div aria-label={item.name} data-trace-step={item.status} role="group">{@render statusLine(item, item.name)}</div>
            {/if}
          {/each}
        </Trace>
      {/if}
    </TraceCollapsibleContent>
  </TraceCollapsible>
</div>
