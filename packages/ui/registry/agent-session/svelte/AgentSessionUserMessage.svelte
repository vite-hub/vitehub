<script lang="ts">
  import { isLongMessage } from "../core.ts";

  let { text }: { text: string } = $props();

  let expanded = $state(false);
  const long = $derived(isLongMessage(text));
</script>

<div data-slot="agent-session-user">
  <h3 data-slot="agent-session-sr">You</h3>
  <div data-slot="agent-session-bubble" data-folded={long && !expanded ? "" : undefined}>
    <div data-slot="agent-session-bubble-text">{text}</div>{#if long}<button type="button" data-slot="agent-session-bubble-more" aria-expanded={expanded ? "true" : "false"} onclick={() => (expanded = !expanded)}>
      {expanded ? "Show less" : "Show more"}
    </button>{/if}
  </div>
</div>
