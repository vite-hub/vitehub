<script lang="ts">
  import GitBranch from "@lucide/svelte/icons/git-branch";
  import LoaderCircle from "@lucide/svelte/icons/loader-circle";
  import Search from "@lucide/svelte/icons/search";
  import { Marker, MarkerContent, MarkerIcon, MarkerSeparator } from "../../marker/svelte/index.ts";
</script>

<div data-slot="example-marker" style="display: flex; flex-direction: column; gap: 0.75rem; max-width: 28rem">
  <Marker>
    <MarkerIcon><GitBranch /></MarkerIcon>
    <MarkerContent>Switched to fix/frozen-lockfile</MarkerContent>
  </Marker>
  <Marker role="status">
    <MarkerIcon><LoaderCircle /></MarkerIcon>
    <MarkerContent>Thinking...</MarkerContent>
  </Marker>
  <MarkerSeparator>
    <MarkerContent>Conversation compacted</MarkerContent>
  </MarkerSeparator>
  <Marker variant="outline">
    <MarkerIcon><Search /></MarkerIcon>
    <MarkerContent>Explored 4 files</MarkerContent>
  </Marker>
  <Marker>
    {#snippet render({ props, children })}
      <a {...props} href="#latest">{@render children?.()}</a>
    {/snippet}
    <MarkerContent>Jump to the latest message</MarkerContent>
  </Marker>
</div>
