<script lang="ts">
  import { PatchDiff } from "../.generated/svelte/components/vitehub/code-view/index.ts";
  import { FileTree } from "../.generated/svelte/components/vitehub/file-tree/index.ts";
  import { counts, decorations, patchOf, paths, sorts } from "./pierre-counts.ts";

  let turn = $state(0);
  let sort = $state(0);
  let decoration = $state(0);
  const shown = new URLSearchParams(location.search).get("case") ?? "handler";
  Object.assign(window, { rerender: () => { turn += 1; counts.parentRenders += 1; }, swapDecoration: () => { decoration = 1; }, swapSort: () => { sort = 1; } });
</script>

{#if shown === "tree"}
  <FileTree
    {paths}
    style="height: 300px"
    options={{
      composition: { contextMenu: { enabled: true, onOpen: () => { counts.opened = turn; }, render: () => document.createElement("div") } },
      initialExpandedPaths: turn < 0 ? [] : ["src"],
      initialExpansion: "closed",
      onSelectionChange: () => { counts.selected = turn; },
      renderRowDecoration: decorations[decoration],
      search: true,
      sort: sorts[sort],
    }}
  />
{:else}
  <div style="height: 400px; overflow: auto" id="scroller">
    <PatchDiff patch={patchOf("large.ts")} lineAnnotations={[]} selectedLines={{ end: 7, side: "additions", start: 5 }} options={{ diffStyle: turn < 0 ? "split" : "unified", onLineClick: () => { counts.clicks = turn; } }} />
  </div>
{/if}
