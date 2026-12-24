<script lang="ts">
  import Globe from "@lucide/svelte/icons/globe";
  import History from "@lucide/svelte/icons/history";
  import ListTree from "@lucide/svelte/icons/list-tree";
  import { Workbench, type WorkbenchSurface } from "../../workbench/svelte/index.ts";

  const surfaces: WorkbenchSurface[] = [
    { id: "browser", label: "Browser", icon: Globe, shortcut: "b" },
    { id: "outline", label: "Outline", icon: ListTree, shortcut: "o" },
    { id: "history", label: "History", icon: History, shortcut: "h" },
  ];
</script>

{#snippet renderSurface({ surface }: { surface: WorkbenchSurface })}
  <label>{surface.label} <input data-surface={surface.id} /></label>
{/snippet}

<div data-slot="example-workbench" style="height: 22rem; contain: layout; overflow: hidden">
  <Workbench {surfaces} defaultSurface="browser" defaultPanelOpen {renderSurface}>
    <main>Editor</main>
  </Workbench>
</div>
