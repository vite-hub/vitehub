<script module lang="ts">
  import type { Component } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { AgentSessionWorkEntry, AgentSessionWorkGroupProps as Props, AgentSessionWorkGroupSlots, AgentSessionWorkKind } from "../types.ts";

  export type AgentSessionWorkGroupProps = SvelteProps<Props, NoEmits, AgentSessionWorkGroupSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;

  const hasRenderedContent = (node: Node) => [...node.childNodes].some(child => child.nodeType === Node.ELEMENT_NODE || (child.nodeType === Node.TEXT_NODE && (child as Text).data !== ""));
</script>

<script lang="ts">
  import Brain from "@lucide/svelte/icons/brain";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import CircleX from "@lucide/svelte/icons/circle-x";
  import FilePenLine from "@lucide/svelte/icons/file-pen-line";
  import FileText from "@lucide/svelte/icons/file-text";
  import Globe from "@lucide/svelte/icons/globe";
  import ListChecks from "@lucide/svelte/icons/list-checks";
  import Plug from "@lucide/svelte/icons/plug";
  import Search from "@lucide/svelte/icons/search";
  import Sparkles from "@lucide/svelte/icons/sparkles";
  import Terminal from "@lucide/svelte/icons/terminal";
  import Wrench from "@lucide/svelte/icons/wrench";
  import { untrack } from "svelte";
  import { failedSteps, stepsLabel, toggled } from "../core.ts";

  let { label, entries, defaultOpen = false, detail, ...rest }: AgentSessionWorkGroupProps = $props();

  const icons: Record<AgentSessionWorkKind, Component<{ "aria-hidden"?: "true" }>> = {
    command: Terminal,
    edit: FilePenLine,
    read: FileText,
    search: Search,
    web: Globe,
    mcp: Plug,
    skill: Sparkles,
    thinking: Brain,
    plan: ListChecks,
    tool: Wrench,
  };

  let open = $state(untrack(() => defaultOpen));
  let openRows = $state.raw<ReadonlySet<string>>(new Set());
  let plainRows = $state.raw<ReadonlyMap<string, AgentSessionWorkEntry>>(new Map());
  const failed = $derived(failedSteps(entries));

  function toggleRow(id: string) {
    openRows = toggled(openRows, id);
    if (!openRows.has(id)) plainRows = new Map([...plainRows].filter(([row]) => row !== id));
  }

  const checked = (snapshot: AgentSessionWorkEntry) => (node: HTMLElement) => {
    if (!hasRenderedContent(node)) plainRows = new Map(untrack(() => plainRows)).set(snapshot.id, snapshot);
  };
</script>

{#snippet glyph(Glyph: Component<{ "aria-hidden"?: "true" }>)}<Glyph aria-hidden="true" />{/snippet}

<div {...rest} data-slot="agent-session-work" data-open={open ? "" : undefined}>
  <button type="button" data-slot="agent-session-work-summary" aria-expanded={open ? "true" : "false"} onclick={() => (open = !open)}>
    <span>{label ?? stepsLabel(entries.length)}</span>
    {#if label}<span data-slot="agent-session-work-count">{stepsLabel(entries.length)}</span>{/if}
    {#if failed}<span data-slot="agent-session-work-failed">{failed} failed</span>{/if}
    <ChevronDown data-slot="agent-session-work-chevron" aria-hidden="true" />
  </button>
  {#if open}
    <div data-slot="agent-session-work-list">
      {#each entries as entry (entry.id)}
        {#snippet line()}
          <span data-slot="agent-session-work-icon" data-status={entry.status}>{@render glyph(entry.status === "error" ? CircleX : icons[entry.kind])}</span>
          <span data-slot="agent-session-work-label">
            <span data-slot="agent-session-work-title">{entry.label}</span>
            {#if entry.preview}<span data-slot="agent-session-work-preview">{entry.preview}</span>{/if}
          </span>
          {#if entry.trailing}<span data-slot="agent-session-work-trailing">{entry.trailing}</span>{/if}
        {/snippet}
        <div data-slot="agent-session-work-row" data-kind={entry.kind} data-open={openRows.has(entry.id) ? "" : undefined}>
          {#if entry.detail}
            <button type="button" data-slot="agent-session-work-line" aria-expanded={openRows.has(entry.id) ? "true" : "false"} onclick={() => toggleRow(entry.id)}>{@render line()}</button>
          {:else}
            <div data-slot="agent-session-work-line">{@render line()}</div>
          {/if}
          {#if entry.detail && openRows.has(entry.id)}
            <!-- A change to any entry field should retry an empty snippet. -->
            {@const snapshot = { ...entry }}
            {#if detail && plainRows.get(entry.id) !== snapshot}
              <div data-slot="agent-session-work-detail" {@attach checked(snapshot)}>{@render detail({ entry })}</div>
            {:else}
              <pre data-slot="agent-session-work-detail">{entry.detail}</pre>
            {/if}
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</div>
