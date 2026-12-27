<script module lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { AgentSessionTimelineProps as Props, AgentSessionTimelineSlots } from "../types.ts";

  export type AgentSessionTimelineProps = SvelteProps<Props, NoEmits, AgentSessionTimelineSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;
</script>

<script lang="ts">
  import { Markdown } from "../../markdown/svelte/index.ts";
  import AgentSessionUserMessage from "./AgentSessionUserMessage.svelte";
  import AgentSessionWorkGroup from "./AgentSessionWorkGroup.svelte";

  let { items, "item-user": itemUser, "item-assistant": itemAssistant, "item-work": itemWork, "item-divider": itemDivider, "work-detail": workDetail, ...rest }: AgentSessionTimelineProps = $props();
</script>

<div {...rest} data-slot="agent-session-timeline">
  {#each items as item (item.id)}
    {#if item.type === "user" && itemUser}
      <div data-slot="agent-session-item">{@render itemUser({ item })}</div>
    {:else if item.type === "assistant" && itemAssistant}
      <div data-slot="agent-session-item">{@render itemAssistant({ item })}</div>
    {:else if item.type === "work" && itemWork}
      <div data-slot="agent-session-item">{@render itemWork({ item })}</div>
    {:else if item.type === "divider" && itemDivider}
      <div data-slot="agent-session-item">{@render itemDivider({ item })}</div>
    {:else if item.type === "user"}
      <AgentSessionUserMessage text={item.text} />
    {:else if item.type === "assistant"}
      <div data-slot="agent-session-assistant"><Markdown value={item.text} /></div>
    {:else if item.type === "divider"}
      <div data-slot="agent-session-divider" role="separator">{item.label}</div>
    {:else}
      <AgentSessionWorkGroup label={item.label} entries={item.entries} defaultOpen={item.defaultOpen} detail={workDetail} />
    {/if}
  {/each}
</div>
