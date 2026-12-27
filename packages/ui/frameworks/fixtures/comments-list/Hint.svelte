<script lang="ts">
  import type { Snippet } from "svelte";

  let { side, hint, shortcut, children }: { side: string; hint: string; shortcut: string; children: Snippet } = $props();
</script>

<span data-shortcut={shortcut} data-side={side} data-slot="example-hint" title={hint}>{@render children()}</span>
