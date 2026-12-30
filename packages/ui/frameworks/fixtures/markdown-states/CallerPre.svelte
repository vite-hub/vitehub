<script lang="ts">
  import type { Snippet } from "svelte";

  let { language, children }: { language?: string; children?: Snippet } = $props();
</script>

<figure data-slot="caller-pre"><figcaption>{language}</figcaption>{@render children?.()}</figure>
