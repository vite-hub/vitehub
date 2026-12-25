<script module lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { AgentSessionDetailsSectionProps as Props, AgentSessionDetailsSectionSlots } from "../types.ts";

  export type AgentSessionDetailsSectionProps = SvelteProps<Props, NoEmits, AgentSessionDetailsSectionSlots> & Omit<HTMLAttributes<HTMLElement>, "children" | "title">;
</script>

<script lang="ts">
  let { title, actions, children, ...rest }: AgentSessionDetailsSectionProps = $props();
</script>

<section {...rest} data-slot="agent-session-details-section">
  {#if title || actions}
    <div data-slot="agent-session-section-heading">
      {#if title}<h3>{title}</h3>{/if}
      {#if actions}<div data-slot="agent-session-section-actions">{@render actions()}</div>{/if}
    </div>
  {/if}
  <div data-slot="agent-session-section-rows">{@render children?.()}</div>
</section>
