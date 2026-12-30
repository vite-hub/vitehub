<script lang="ts">
  import { useMentionChips } from "./mention.ts";

  let { label = "", user = "" }: { label?: string; user?: string } = $props();

  const chips = useMentionChips();
  const text = $derived(`@${label}`);
</script>

{#if chips?.mentions.includes(user)}<span data-self={user === chips.self ? "true" : undefined} data-slot="comment-mention">{text}</span>{:else}{text}{/if}
