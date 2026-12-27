<script lang="ts">
  import Globe from "@lucide/svelte/icons/globe";
  import History from "@lucide/svelte/icons/history";
  import ListTree from "@lucide/svelte/icons/list-tree";
  import Star from "@lucide/svelte/icons/star";
  import { Workbench, type WorkbenchSurface } from "../../.generated/svelte/components/vitehub/workbench/index.ts";

  const frame = "height: 22rem; contain: layout; overflow: hidden";
  const three: WorkbenchSurface[] = [
    { id: "browser", label: "Browser", icon: Globe, shortcut: "b" },
    { id: "outline", label: "Outline", icon: ListTree, shortcut: "o" },
    { id: "history", label: "History", icon: History, shortcut: "h" },
  ];
  const one: WorkbenchSurface[] = [{ id: "browser", label: "Browser", icon: Globe }];
  const many: WorkbenchSurface[] = Array.from({ length: 10 }, (_, index) => ({ id: `tab-${index + 1}`, label: `Tab number ${index + 1}`, icon: Star }));
  const none: WorkbenchSurface[] = [];
  let surface = $state<string | null>("browser");
  let open = $state(true);
  let changes = $state(0);
  let rest = $state.raw(three);
</script>

{#snippet field({ surface: item }: { surface: WorkbenchSurface })}
  <label>{item.label} <input data-surface={item.id} /></label>
{/snippet}
{#snippet homeField({ surface: item }: { surface: WorkbenchSurface })}
  <label>{item.label} home surface <input data-surface={item.id} /></label>
{/snippet}
{#snippet label({ surface: item }: { surface: WorkbenchSurface })}
  <p>{item.label}</p>
{/snippet}
{#snippet list({ surface: item }: { surface: WorkbenchSurface })}
  <p>{item.label} list</p>
{/snippet}
{#snippet browser()}
  <label>Browser <input data-surface="browser" /></label>
{/snippet}
{#snippet outline()}
  <p>Outline tree</p>
{/snippet}
{#snippet launcher()}<p data-slot="example-launcher">Pick a tool</p>{/snippet}
{#snippet controls()}<button type="button" data-slot="example-control">Control</button>{/snippet}

<div data-slot="example-workbench-states">
  <div data-slot="example-one" style={frame}>
    <Workbench surfaces={one} defaultPanelOpen defaultSurface="browser" renderSurface={field}>
      <main>Editor</main>
    </Workbench>
  </div>
  <div data-slot="example-many" style="{frame}; width: 30rem">
    <Workbench surfaces={many} defaultPanelOpen defaultSurface="tab-8" renderSurface={label}>
      <main>Editor</main>
    </Workbench>
  </div>
  <div data-slot="example-none" style={frame}>
    <Workbench surfaces={none} defaultPanelOpen>
      <main>Editor</main>
    </Workbench>
  </div>
  <div data-slot="example-parts" style={frame}>
    <Workbench surfaces={three} floatingToggle panelLabel="Tools" {launcher} panel-controls={controls} renderSurface={label}>
      <main>Editor</main>
    </Workbench>
  </div>
  <div data-slot="example-bound" style={frame}>
    <button type="button" data-slot="example-pick" onclick={() => { surface = "history"; }}>Pick history</button>
    <button type="button" data-slot="example-toggle" onclick={() => { open = !open; }}>Toggle</button>
    <p data-slot="example-log">{`Surface ${surface ?? "none"}, panel ${open ? "open" : "closed"}, changes ${changes}`}</p>
    <Workbench surfaces={three} bind:surface bind:panelOpen={open} onSurfaceChange={() => { changes += 1; }} surface-browser={browser} surface-outline={outline} renderSurface={list}>
      <main>Editor</main>
    </Workbench>
  </div>
  <div data-slot="example-float" style={frame}>
    <Workbench surfaces={three} floatable defaultPanelOpen defaultSurface="browser" renderSurface={field}>
      <main>Editor</main>
    </Workbench>
  </div>
  <div data-slot="example-stale" style={frame}>
    <button type="button" data-slot="example-remove" onclick={() => (rest = three.filter((item) => item.id !== "outline"))}>Remove Outline</button>
    <Workbench surfaces={rest} home="browser" defaultPanelOpen defaultSurface="outline" renderSurface={label}>
      <main>Editor</main>
    </Workbench>
  </div>
  <div data-slot="example-home" style={frame}>
    <Workbench surfaces={three} home="browser" floatable defaultPanelOpen defaultSurface="outline" renderSurface={homeField}>
      <main>Editor</main>
    </Workbench>
  </div>
</div>
