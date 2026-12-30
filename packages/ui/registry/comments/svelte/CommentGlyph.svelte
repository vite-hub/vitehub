<script lang="ts">
  import { commentIconPath } from "@vite-hub/ui/comments/core";

  let { active, leading = false }: { active?: boolean; leading?: boolean } = $props();
</script>

<svg aria-hidden="true" data-slot={leading ? "leadingIcon" : "comment-icon"} fill="currentColor" height="1em" viewBox="0 0 24 24" width="1em"><path d={commentIconPath(active)} /></svg>
