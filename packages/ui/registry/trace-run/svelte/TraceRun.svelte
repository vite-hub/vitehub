<script lang="ts" generics="Run extends TraceRunData">
  import "../../core/vitehub.css";
  import "../trace-run.css";
  import type { HTMLAttributes } from "svelte/elements";
  import { payloadText } from "../../../../internal/src/payload-text.ts";
  import { CodeBlock, CodeBlockContent } from "../../code-block/svelte/index.ts";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceLine, TraceTitle } from "../../trace/svelte/index.ts";
  import { attributesOf } from "../format.ts";
  import type { TraceRunData, TraceRunProps, TraceRunSlots } from "../types.ts";
  import TraceRunStatus from "./TraceRunStatus.svelte";

  let { run, defaultOpen = false, title, step, ...rest }: SvelteProps<TraceRunProps<Run>, NoEmits, TraceRunSlots<Run>> & Omit<HTMLAttributes<HTMLDivElement>, "children" | "title"> = $props();

  const steps = $derived(run.steps.map((item) => ({ item, attributes: attributesOf(item) })));
  let openedSteps = $state<Record<string, boolean>>({});
  function markStepOpen(id: string, open: boolean) {
    if (open && !openedSteps[id]) openedSteps[id] = true;
  }
</script>

{#snippet statusLine(item: { status: string; durationMs?: number }, name?: string)}
  <TraceRunStatus {item}>{#if name !== undefined}{name}{:else if title}{@render title({ run })}{:else}Trace {run.id}{/if}</TraceRunStatus>
{/snippet}

<div {...rest} data-slot="trace-run" data-run-status={run.status}>
  <TraceCollapsible {defaultOpen}>
    <TraceCollapsibleTrigger>{@render statusLine(run)}</TraceCollapsibleTrigger>
    <TraceCollapsibleContent>
      {#if run.steps.length === 0}
        <TraceLine status="pending"><TraceTitle>No steps recorded.</TraceTitle></TraceLine>
      {:else}
        <Trace>
          {#each steps as { item, attributes } (item.id)}
            {#if step}
              <div aria-label={item.name} data-trace-step={item.status} role="group">{@render step({ step: item })}</div>
            {:else if attributes}
              <TraceCollapsible aria-label={item.name} data-trace-step={item.status} onOpenChange={(open) => markStepOpen(item.id, open)} role="group">
                <TraceCollapsibleTrigger>{@render statusLine(item, item.name)}</TraceCollapsibleTrigger>
                <TraceCollapsibleContent>
                  {#if openedSteps[item.id]}
                    <CodeBlock size="sm"><CodeBlockContent wrap>{payloadText(attributes)}</CodeBlockContent></CodeBlock>
                  {/if}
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
