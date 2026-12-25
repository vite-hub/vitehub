<script module lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { WorkbenchIcon } from "../../workbench/svelte/index.ts";
  import type * as Contract from "../types.ts";

  export type AgentSessionSurface = Contract.AgentSessionSurface<WorkbenchIcon>;
  export type AgentSessionProps = SvelteProps<Contract.AgentSessionProps<WorkbenchIcon>, Contract.AgentSessionEmits, Omit<Contract.AgentSessionSlots<WorkbenchIcon>, "surface">>
    & Omit<HTMLAttributes<HTMLElement>, "children" | "title">
    & { renderSurface?: Snippet<[{ surface: AgentSessionSurface }]> };

  const noSurfaces: AgentSessionSurface[] = [];
</script>

<script lang="ts">
  import "../../core/vitehub.css";
  import "../agent-session.css";
  import Bot from "@lucide/svelte/icons/bot";
  import Maximize2 from "@lucide/svelte/icons/maximize-2";
  import Minimize2 from "@lucide/svelte/icons/minimize-2";
  import PanelRight from "@lucide/svelte/icons/panel-right";
  import SquareMenu from "@lucide/svelte/icons/square-menu";
  import { untrack } from "svelte";
  import { Workbench } from "../../workbench/svelte/index.ts";
  import { createDetailsCard, detailsFitInline, popoverOpened, surfaceForShortcut } from "../core.ts";
  import { readLayout, writeLayout } from "../layout.ts";
  import { agentSessionProviderLabel, providerLogo } from "../providers.ts";
  import AgentSessionTitle from "./AgentSessionTitle.svelte";

  let { title, subtitle, provider, surfaces = noSurfaces, storageKey, surface, surface: boundSurface = $bindable(), defaultSurface = null, panelOpen, panelOpen: boundPanelOpen = $bindable(), defaultPanelOpen = false, maximized, maximized: boundMaximized = $bindable(), defaultMaximized = false, defaultDetailsClosed = false, defaultWidth = 560, onSurfaceChange, onPanelOpenChange, onMaximizedChange, heading, actions, details, body: bodySlot, renderSurface, children, ...rest }: AgentSessionProps = $props();

  let bench = $state<ReturnType<typeof Workbench>>();
  let bodyEl = $state<HTMLElement | null>(null);
  let cardEl = $state<HTMLElement | null>(null);
  let localPanelOpen = $state(untrack(() => defaultPanelOpen));
  let localMaximized = $state(untrack(() => defaultMaximized));
  let detailsOpen = $state(untrack(() => !defaultDetailsClosed));
  let popoverOpen = $state(false);
  let bodyWidth = $state(0);
  let restoredKey = $state<string | undefined | null>(null);
  const detailsId = $props.id();
  const isPanelOpen = $derived(panelOpen ?? localPanelOpen);
  const isMaximized = $derived(maximized ?? localMaximized);
  const detailsInline = $derived(detailsFitInline(bodyWidth));
  const card = createDetailsCard({ body: () => bodyEl, card: () => cardEl, measured: (width) => { bodyWidth = width; } });
  const attrs = $derived(Object.fromEntries(Object.entries(rest).filter(([key]) => !key.startsWith("surface-"))));
  const surfaceSlots = $derived(Object.fromEntries(Object.entries(rest).filter(([key]) => key.startsWith("surface-"))));

  function setPanelOpen(open: boolean) {
    if (open === isPanelOpen) return;
    if (panelOpen === undefined) localPanelOpen = open;
    boundPanelOpen = open;
    onPanelOpenChange?.(open);
  }

  function setMaximized(next: boolean) {
    if (next === isMaximized) return;
    if (maximized === undefined) localMaximized = next;
    boundMaximized = next;
    onMaximizedChange?.(next);
  }

  export function openSurface(id: string) {
    bench?.openSurface(id);
  }

  export function closeSurface(id: string) {
    bench?.closeSurface(id);
  }

  export function togglePanel() {
    const open = !isPanelOpen;
    if (!open) setMaximized(false);
    setPanelOpen(open);
  }

  $effect.pre(() => {
    const stored = readLayout(storageKey);
    localPanelOpen = stored.panelOpen ?? untrack(() => defaultPanelOpen);
    detailsOpen = stored.detailsOpen ?? untrack(() => !defaultDetailsClosed);
    localMaximized = stored.maximized ?? untrack(() => defaultMaximized);
    restoredKey = storageKey;
  });
  $effect(() => card.mount());
  let written: { detailsOpen: boolean; maximized: boolean } | undefined;
  $effect(() => {
    const layout = { detailsOpen, maximized: isMaximized };
    const last = written;
    written = layout;
    if (last && (last.detailsOpen !== layout.detailsOpen || last.maximized !== layout.maximized) && untrack(() => restoredKey === storageKey)) writeLayout(untrack(() => storageKey), layout);
  });
  $effect(() => {
    if (detailsInline) popoverOpen = false;
    untrack(card.stop);
  });

  function detailsToggled(event: Event) {
    const open = popoverOpened(event);
    popoverOpen = open;
    card.toggled(open);
  }

  function launcherKeys(event: KeyboardEvent) {
    const match = surfaceForShortcut(surfaces, event.key);
    if (!match) return;
    event.preventDefault();
    openSurface(match.id);
  }

  const open = $derived(isPanelOpen && surfaces.length > 0);
  const showDetails = $derived(detailsInline ? detailsOpen : popoverOpen);
  const logo = $derived(provider ? providerLogo(provider) : undefined);
  const panelLabel = $derived(isPanelOpen ? "Close the right panel" : "Open the right panel");
  const maximizeLabel = $derived(isMaximized ? "Restore panel size" : "Maximize panel");
  const label = $derived(typeof rest["aria-label"] === "string" ? rest["aria-label"] : title);
</script>

{#snippet panelControls()}
  <button type="button" data-slot="agent-session-maximize" aria-label={maximizeLabel} title={maximizeLabel} aria-pressed={isMaximized ? "true" : "false"} onclick={() => setMaximized(!isMaximized)}>
    {#if isMaximized}<Minimize2 aria-hidden="true" />{:else}<Maximize2 aria-hidden="true" />{/if}
  </button>
{/snippet}

{#snippet launcher()}
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions, a11y_no_static_element_interactions -->
  <div data-slot="agent-session-launcher" tabindex="0" aria-label="Open a surface" onkeydown={launcherKeys}>
    <div data-slot="agent-session-launcher-inner">
      <h3 data-slot="agent-session-launcher-title">Open a surface</h3>
      <div data-slot="agent-session-launcher-list">
        {#each surfaces as item (item.id)}
          <button type="button" data-slot="agent-session-launcher-item" onclick={() => openSurface(item.id)}>
            <item.icon aria-hidden="true" />
            <span data-slot="agent-session-launcher-label">{item.label}</span>
            {#if item.shortcut}<kbd data-slot="agent-session-kbd">{item.shortcut.toUpperCase()}</kbd>{/if}
          </button>
        {/each}
      </div>
    </div>
  </div>
{/snippet}

{#key storageKey}
<section
  {...attrs}
  data-slot="agent-session"
  aria-label={label}
  data-panel-open={open ? "" : undefined}
  data-maximized={open && isMaximized ? "" : undefined}
  data-details={details && showDetails ? (detailsInline ? "inline" : "popover") : undefined}
>
  <Workbench
    {...surfaceSlots}
    bind:this={bench}
    {surfaces}
    bind:surface={() => surface, (next) => { boundSurface = next; }}
    {defaultSurface}
    bind:panelOpen={() => isPanelOpen, () => {}}
    {defaultWidth}
    {storageKey}
    panelLabel="The right panel"
    {onSurfaceChange}
    onPanelOpenChange={() => togglePanel()}
    {renderSurface}
    panel-controls={panelControls}
    {launcher}
  >
    <div data-slot="agent-session-main">
      <header data-slot="agent-session-header">
        <div data-slot="agent-session-heading">
          {#if heading}
            {@render heading()}
          {:else}
            <AgentSessionTitle>{title}</AgentSessionTitle>
            {#if provider}
              <span data-slot="agent-session-provider" data-provider={provider}>
                {#if logo}
                  <svg data-slot="agent-session-provider-logo" aria-hidden="true" fill="currentColor" viewBox={logo.viewBox} xmlns="http://www.w3.org/2000/svg"><path d={logo.path} /></svg>
                {:else}
                  <Bot aria-hidden="true" />
                {/if}
                <span>{agentSessionProviderLabel(provider)}</span>
              </span>
            {/if}
            {#if subtitle}<span data-slot="agent-session-subtitle">{subtitle}</span>{/if}
          {/if}
        </div>
        <div data-slot="agent-session-controls">
          {@render actions?.()}
          {#if details && detailsInline}
            <button type="button" data-slot="agent-session-details-toggle" aria-label="Session details" title="Session details" aria-pressed={showDetails ? "true" : "false"} onclick={() => (detailsOpen = !detailsOpen)}>
              <SquareMenu aria-hidden="true" />
            </button>
          {:else if details}
            <button type="button" data-slot="agent-session-details-toggle" aria-label="Session details" title="Session details" aria-pressed={showDetails ? "true" : "false"} popovertarget={detailsId}>
              <SquareMenu aria-hidden="true" />
            </button>
          {/if}
          {#if !open && surfaces.length}
            <button type="button" data-slot="agent-session-panel-toggle" aria-label={panelLabel} title={panelLabel} aria-pressed={isPanelOpen ? "true" : "false"} onclick={() => togglePanel()}>
              <PanelRight aria-hidden="true" />
            </button>
          {/if}
        </div>
      </header>
      <div bind:this={bodyEl} data-slot="agent-session-body">
        {#if bodySlot}
          {@render bodySlot()}
        {:else}
          <div data-slot="agent-session-scroll">
            <div data-slot="agent-session-lane">{@render children?.()}</div>
          </div>
        {/if}
        {#if details && detailsInline && detailsOpen}
          <aside data-slot="agent-session-details" aria-label="Session details">
            <div data-slot="agent-session-details-card">{@render details()}</div>
          </aside>
        {/if}
        {#if details && !detailsInline}
          <aside id={detailsId} bind:this={cardEl} popover="auto" data-slot="agent-session-details" aria-label="Session details" onbeforetoggle={detailsToggled}>
            {#if popoverOpen}<div data-slot="agent-session-details-card">{@render details()}</div>{/if}
          </aside>
        {/if}
      </div>
    </div>
  </Workbench>
</section>
{/key}
