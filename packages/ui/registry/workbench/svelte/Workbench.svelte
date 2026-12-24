<script lang="ts" module>
  import type { Component, Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type * as Contract from "../types.ts";

  export type WorkbenchIcon = Component<{ "aria-hidden"?: "true"; "data-slot"?: string }>;
  export type WorkbenchSurface = Contract.WorkbenchSurface<WorkbenchIcon>;
  export type WorkbenchProps = SvelteProps<Contract.WorkbenchProps<WorkbenchIcon>, Contract.WorkbenchEmits, Omit<Contract.WorkbenchSlots<WorkbenchIcon>, "surface">>
    & Omit<HTMLAttributes<HTMLDivElement>, "children">
    & { renderSurface?: Snippet<[{ surface: WorkbenchSurface }]> };
</script>

<script lang="ts">
  import "../../core/vitehub.css";
  import "../workbench.css";
  import Columns2 from "@lucide/svelte/icons/columns-2";
  import Ellipsis from "@lucide/svelte/icons/ellipsis";
  import GripVertical from "@lucide/svelte/icons/grip-vertical";
  import PanelLeft from "@lucide/svelte/icons/panel-left";
  import PanelRight from "@lucide/svelte/icons/panel-right";
  import PictureInPicture2 from "@lucide/svelte/icons/picture-in-picture-2";
  import Plus from "@lucide/svelte/icons/plus";
  import { Tabs, TabsPanel } from "@ui-sdk/svelte/tabs";
  import { onMount, tick, untrack } from "svelte";
  import { createWorkbench } from "../core.ts";
  import WorkbenchMenu from "./WorkbenchMenu.svelte";
  import WorkbenchTabs from "./WorkbenchTabs.svelte";

  let { surfaces, home, storageKey, surface = $bindable(), defaultSurface, panelOpen = $bindable(), defaultPanelOpen, defaultWidth, minWidth, mainMinWidth, keepMounted, floatingToggle = false, floatable, panelLabel, onSurfaceChange, onPanelOpenChange, renderSurface, launcher, "panel-controls": panelControls, children, ...rest }: WorkbenchProps = $props();

  const id = $props.id();
  let root = $state<HTMLElement | null>(null);
  let columnsEl = $state<HTMLElement | null>(null);
  let snapshot = $state.raw<unknown>(null);
  const attrs = $derived(Object.fromEntries(Object.entries(rest).filter(([key]) => !key.startsWith("surface-"))));
  const core = createWorkbench<WorkbenchIcon>({
    id,
    input: () => ({ surfaces, home, storageKey, surface, defaultSurface, panelOpen, defaultPanelOpen, defaultWidth, minWidth, mainMinWidth, keepMounted, floatingToggle, floatable, panelLabel, launcher: !!launcher }),
    root: () => root,
    columns: () => columnsEl,
    changed: () => {
      snapshot = core.state;
    },
    settled: tick,
    emit: {
      surface: (next) => {
        surface = next;
        onSurfaceChange?.(next);
      },
      panelOpen: (open) => {
        panelOpen = open;
        onPanelOpenChange?.(open);
      },
    },
  });
  const v = $derived.by(() => {
    void snapshot;
    return core.view();
  });
  const moveIcons: Record<"column" | "split" | "panel" | "window", Component<{ "aria-hidden"?: "true" }>> = { column: PanelLeft, split: Columns2, panel: PanelRight, window: PictureInPicture2 };
  const menuItems = (moves: { kind: keyof typeof moveIcons; label: string }[]) => moves.map(({ kind, label }) => ({ id: kind, label, icon: moveIcons[kind] }));

  const keep = (key: string) => (node: HTMLElement) => {
    core.keepBody(key, node);
    return () => core.keepBody(key, null);
  };

  $effect(() => {
    void v;
    untrack(core.sync);
  });
  $effect(() => {
    void surface;
    void surfaces;
    untrack(core.syncSurface);
  });
  $effect(() => {
    void home;
    void surfaces;
    untrack(core.settle);
  });
  $effect(() => {
    void v;
    untrack(core.placeSurfaces);
  });
  onMount(() => {
    core.mount();
    return core.unmount;
  });

  export function openSurface(key: string) {
    core.openSurface(key);
  }
  export function closeSurface(key: string) {
    core.closeSurface(key);
  }
  export function putSurface(key: string, place: Contract.WorkbenchPlace) {
    return core.putSurface(key, place);
  }
  export function locateSurface(key: string) {
    return core.locateSurface(key);
  }
  export function togglePanel() {
    core.togglePanel();
  }
  export function floatSurface(key: string) {
    core.floatSurface(key);
  }
  export function dockSurface(key: string) {
    core.dockSurface(key);
  }
</script>

{#snippet content(item: WorkbenchSurface)}
  {#if rest[`surface-${item.id}`]}{@render (rest[`surface-${item.id}`] as Snippet<[{ surface: WorkbenchSurface }]>)({ surface: item })}{:else}{@render renderSurface?.({ surface: item })}{/if}
{/snippet}

{#snippet ghost(item: WorkbenchSurface, x: number, y: number)}
  <div data-slot="workbench-drag-ghost" style:--vh-workbench-ghost-x={`${x}px`} style:--vh-workbench-ghost-y={`${y}px`}>
    <item.icon data-slot="workbench-tab-icon" aria-hidden="true" />
    {item.label}
  </div>
{/snippet}

{#snippet floatingWindow(key: string, item: WorkbenchSurface, place: { x: number; y: number; width: number; height: number })}
  <section
    data-slot="workbench-window"
    aria-label={item.label}
    style:--vh-workbench-window-x={`${place.x}px`}
    style:--vh-workbench-window-y={`${place.y}px`}
    style:--vh-workbench-window-width={`${place.width}px`}
    style:--vh-workbench-window-height={`${place.height}px`}
    style:--vh-workbench-window-z={50 + v.stack.indexOf(key)}
    onpointerdowncapture={() => core.raise(key)}
    onpointerup={(event) => core.keepWindowSize(event, key)}
  >
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <header data-slot="workbench-window-bar" onpointerdown={(event) => core.startWindowMove(event, key)}>
      <button type="button" data-slot="workbench-window-grip" aria-label={`Move ${item.label}`} title="Drag to move, or use the arrow keys" onkeydown={(event) => core.moveWindowWithKeys(event, key)}>
        <GripVertical aria-hidden="true" />
      </button>
      <item.icon data-slot="workbench-tab-icon" aria-hidden="true" />
      <span>{item.label}</span>
      <button type="button" data-slot="workbench-panel-toggle" aria-label={`Dock ${item.label}`} title={`Dock ${item.label}`} onclick={() => core.dockSurface(key)}>
        <PanelRight aria-hidden="true" />
      </button>
    </header>
    <div id={v.windowBodyId(key)} data-slot="workbench-window-body" data-window-body={v.windowBody(key)}>
      {#if !v.hosted.length}{@render content(item)}{/if}
    </div>
  </section>
{/snippet}

<div
  {...attrs}
  bind:this={root}
  data-slot="workbench"
  data-panel-open={v.open ? "" : undefined}
  data-resizing={v.resizing ? "" : undefined}
  data-moving={v.drag ? "" : undefined}
  style:--vh-workbench-panel-width={`${v.width}px`}
  style:--vh-workbench-panel-min={`${v.minWidth}px`}
  style:--vh-workbench-main-min={`${v.mainMinWidth}px`}
>
  <div data-slot="workbench-main">
    {#if v.hosted.length}
      <div bind:this={columnsEl} data-slot="workbench-columns" tabindex="-1" data-tabbed={v.tabbed ? "" : undefined} style:--vh-workbench-column-count={v.shown.length}>
        {#if v.tabbed}
          {#each v.shown as column, index (column.tabs[0])}
            <Tabs bind:value={() => column.active, (next) => { if (next) core.activate(next); }}>
              {#snippet render({ props: part, state, children: inner })}
                <div {...part} data-slot="workbench-column-header" data-column={index} style:--vh-workbench-column={index + 1}>{@render inner?.(state)}</div>
              {/snippet}
              <WorkbenchTabs label={`Tabs in column ${index + 1}`} tabs={v.tabItems(column.tabs)} active={column.active} closable={v.closable} tabId={v.tabId} draggable={!v.narrow} onClose={core.closeColumnTab} onDrag={core.startTabDrag} />
              {#if v.columnAvailable(column.tabs).length}
                <WorkbenchMenu data-slot="workbench-new-tab" data-motion="none" label={`Open in column ${index + 1}`} items={v.columnAvailable(column.tabs)} onSelect={(item) => core.putSurface(item, { kind: "column", column: v.narrow ? undefined : index })}>
                  <Plus aria-hidden="true" />
                </WorkbenchMenu>
              {/if}
              {#if column.active && v.moves(column.active).length}
                <div data-slot="workbench-controls">
                  <WorkbenchMenu data-slot="workbench-tab-menu" data-motion="none" label={`Move ${v.surfaceById.get(column.active)!.label}`} items={menuItems(v.moves(column.active))} onSelect={(kind) => core.move(column.active!, kind)}>
                    <Ellipsis aria-hidden="true" />
                  </WorkbenchMenu>
                </div>
              {/if}
            </Tabs>
          {/each}
        {/if}
        {#each v.hosted as key (key)}
          <div
            {@attach keep(key)}
            data-slot="workbench-surface"
            role={v.inMain(key) && v.tabbed ? "tabpanel" : undefined}
            aria-labelledby={v.inMain(key) && v.tabbed ? v.tabId(key) : undefined}
            data-column={v.shownColumn(key) < 0 ? undefined : v.shownColumn(key)}
            hidden={v.inMain(key) && v.shownColumn(key) < 0}
            style:--vh-workbench-column={v.shownColumn(key) < 0 ? undefined : v.shownColumn(key) + 1}
          >
            {@render content(v.surfaceById.get(key)!)}
          </div>
        {/each}
      </div>
    {/if}
    {@render children?.()}
    {#if floatingToggle && !v.open && v.surfaces.length}
      <button type="button" data-slot="workbench-panel-toggle" class="workbench-floating-toggle" aria-label={v.toggleTitle} title={v.toggleTitle} aria-pressed="false" onclick={() => core.togglePanel()}>
        <PanelRight aria-hidden="true" />
      </button>
    {/if}
  </div>

  {#each v.floating as key (key)}
    {@render floatingWindow(key, v.surfaceById.get(key)!, v.placed(key))}
  {/each}

  {#if v.open}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div
      data-slot="workbench-resizer"
      role="separator"
      tabindex="0"
      aria-orientation="vertical"
      aria-label={`Resize ${v.panelLabel.toLowerCase()}`}
      aria-valuenow={v.width}
      aria-valuemin={v.minWidth}
      onpointerdown={(event) => core.startResize(event)}
      onkeydown={(event) => core.resizeWithKeys(event)}
      ondblclick={() => core.resetWidth()}
    ></div>
  {/if}

  {#if v.panelMounted}
    <Tabs bind:value={() => v.dockedActive, (next) => core.setActive(next)}>
      {#snippet render({ props: part, state, children: inner })}
        <aside {...part} inert={!v.open} data-slot="workbench-panel" aria-label={v.panelLabel}>{@render inner?.(state)}</aside>
      {/snippet}
      <div data-slot="workbench-panel-header" data-empty={v.hosted.length && !v.dockedTabs.length ? "" : undefined}>
        <WorkbenchTabs tabs={v.tabItems(v.dockedTabs)} active={v.active} closable={v.closable} draggable={!v.narrow} onClose={core.closeSurface} onDrag={core.startTabDrag} />
        {#if launcher}
          <button type="button" data-slot="workbench-new-tab" aria-label="Open a surface" onclick={() => core.setActive(null)}>
            <Plus aria-hidden="true" />
          </button>
        {:else if v.available.length}
          <WorkbenchMenu data-slot="workbench-new-tab" data-motion="none" label="Open tab" items={v.available} onSelect={core.openSurface}>
            <Plus aria-hidden="true" />
          </WorkbenchMenu>
        {/if}

        <div data-slot="workbench-controls">
          {@render panelControls?.()}
          {#if v.hosted.length && v.dockedActive && v.moves(v.dockedActive).length}
            <WorkbenchMenu data-slot="workbench-tab-menu" data-motion="none" label={`Move ${v.surfaceById.get(v.dockedActive)!.label}`} items={menuItems(v.moves(v.dockedActive))} onSelect={(kind) => core.move(v.dockedActive!, kind)}>
              <Ellipsis aria-hidden="true" />
            </WorkbenchMenu>
          {/if}
          {#if floatable && !v.narrow && v.dockedActive}
            <button type="button" data-slot="workbench-panel-toggle" data-action="float" aria-label={`Open ${v.surfaceById.get(v.dockedActive)!.label} in a window`} title={`Open ${v.surfaceById.get(v.dockedActive)!.label} in a window`} onclick={() => core.floatSurface(v.dockedActive!)}>
              <PictureInPicture2 aria-hidden="true" />
            </button>
          {/if}
          <button type="button" data-slot="workbench-panel-toggle" aria-label={v.toggleTitle} title={v.toggleTitle} aria-pressed={v.panelOpen ? "true" : "false"} onclick={() => core.togglePanel()}>
            <PanelRight aria-hidden="true" />
          </button>
        </div>
      </div>

      {#each v.visibleTabs as key (key)}
        <TabsPanel value={key} keepMounted>
          {#snippet render({ props: part, state, children: inner })}
            <div {...part} data-slot="workbench-panel-body" data-panel-body={v.windowBody(key)}>
              {@render inner?.(state)}
              {#if v.resizing}<div data-slot="workbench-resize-shield"></div>{/if}
            </div>
          {/snippet}
          {#if !v.hosted.length && !v.floating.includes(key)}{@render content(v.surfaceById.get(key)!)}{/if}
        </TabsPanel>
      {/each}
      {#if !v.active && launcher}<div data-slot="workbench-panel-body">{@render launcher()}</div>{/if}
    </Tabs>
  {/if}

  {#if v.drag?.zone?.box}
    <div
      data-slot="workbench-drop-zone"
      data-place={v.drag.zone.place.kind}
      data-mark={v.drag.zone.mark === undefined ? undefined : ""}
      style:--vh-workbench-zone-x={`${v.drag.zone.box.left}px`}
      style:--vh-workbench-zone-y={`${v.drag.zone.box.top}px`}
      style:--vh-workbench-zone-width={`${v.drag.zone.box.width}px`}
      style:--vh-workbench-zone-height={`${v.drag.zone.box.height}px`}
      style:--vh-workbench-zone-mark={`${v.drag.zone.mark}px`}
    ></div>
  {/if}
  {#if v.drag && !v.drag.window}
    {@render ghost(v.surfaceById.get(v.drag.id)!, v.drag.x, v.drag.y)}
  {/if}
  <div data-slot="workbench-status" aria-live="polite">{v.announcement}</div>
</div>
