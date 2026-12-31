<script lang="ts">
  import "../../core/vitehub.css";
  import "../browser-frame.css";
  import ExternalLink from "@lucide/svelte/icons/external-link";
  import Globe from "@lucide/svelte/icons/globe";
  import LoaderCircle from "@lucide/svelte/icons/loader-circle";
  import Monitor from "@lucide/svelte/icons/monitor";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import Ruler from "@lucide/svelte/icons/ruler";
  import Smartphone from "@lucide/svelte/icons/smartphone";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { DeviceFrame } from "../../device-frame/svelte/index.ts";
  import type { BrowserFrameControl, BrowserFrameEmits, BrowserFrameProps, BrowserFrameSlots, BrowserFrameViewport } from "../types.ts";
  import BrowserFrameButton from "./BrowserFrameButton.svelte";

  let {
    url,
    href,
    loading = false,
    controls = ["reload", "address", "viewport", "rulers", "open"],
    viewport = $bindable(),
    defaultViewport = "desktop",
    rulers = $bindable(),
    defaultRulers = false,
    breakpoints,
    label = "Browser",
    reloadLabel = "Reload",
    viewportLabel = "Viewport",
    rulersLabel = "Rulers",
    openLabel = "Open in a new tab",
    onReload,
    onViewportChange,
    onRulersChange,
    start,
    actions,
    end,
    "address-leading": addressLeading,
    "address-trailing": addressTrailing,
    children: pageContent,
  }: SvelteProps<BrowserFrameProps, BrowserFrameEmits, BrowserFrameSlots> = $props();
  const shownViewport = $derived(viewport ?? defaultViewport);
  const shownRulers = $derived(rulers ?? defaultRulers);
  const has = (control: BrowserFrameControl) => controls.includes(control);
  const viewports = [
    { id: "desktop", label: "Desktop", icon: Monitor },
    { id: "mobile", label: "Mobile", icon: Smartphone },
  ] as const;

  function setViewport(next: BrowserFrameViewport) {
    viewport = next;
    onViewportChange?.(next);
  }

  function setRulers(next: boolean) {
    rulers = next;
    onRulersChange?.(next);
  }
</script>

<div data-slot="browser-frame" data-rulers={shownRulers ? "" : undefined} data-viewport={shownViewport}>
  {#if controls.length || start || actions || end}
    <div aria-label={label} data-slot="browser-frame-bar" role="group">
      {#if has("dots")}<span aria-hidden="true" data-slot="browser-frame-dots"><span></span><span></span><span></span></span>{/if}
      {@render start?.()}
      {#if has("reload")}
        <BrowserFrameButton label={reloadLabel} {loading} onclick={() => loading || onReload?.()}>
          {#if loading}<LoaderCircle aria-hidden="true" data-slot="browser-frame-spinner" strokeWidth={1.75} />{:else}<RefreshCw aria-hidden="true" strokeWidth={1.75} />{/if}
        </BrowserFrameButton>
      {/if}
      {#if has("address")}
        <div data-slot="browser-frame-address">
          {#if addressLeading}{@render addressLeading()}{:else}<Globe aria-hidden="true" data-slot="browser-frame-address-icon" strokeWidth={1.75} />{/if}
          <span data-slot="browser-frame-url" title={url}>{url}</span>
          {@render addressTrailing?.()}
        </div>
      {/if}
      {@render actions?.()}
      {#if has("viewport")}
        <div aria-label={viewportLabel} data-slot="browser-frame-viewports" role="group">
          {#each viewports as item (item.id)}
            <BrowserFrameButton label={item.label} pressed={shownViewport === item.id} onclick={() => setViewport(item.id)}>
              <item.icon aria-hidden="true" strokeWidth={1.75} />
            </BrowserFrameButton>
          {/each}
        </div>
      {/if}
      {#if has("rulers")}
        <BrowserFrameButton label={rulersLabel} pressed={shownRulers} onclick={() => setRulers(!shownRulers)}>
          <Ruler aria-hidden="true" strokeWidth={1.75} />
        </BrowserFrameButton>
      {/if}
      {#if has("open") && href}
        <BrowserFrameButton {href} label={openLabel}>
          <ExternalLink aria-hidden="true" strokeWidth={1.75} />
        </BrowserFrameButton>
      {/if}
      {@render end?.()}
    </div>
  {/if}
  <DeviceFrame {breakpoints} defaultValue={{ on: true }} disabled={shownViewport !== "mobile"} rulers={shownRulers}>
    {#snippet toolbar()}{/snippet}
    {#snippet children(page)}
      {@render pageContent?.({ ...page, viewport: shownViewport })}
    {/snippet}
  </DeviceFrame>
</div>
