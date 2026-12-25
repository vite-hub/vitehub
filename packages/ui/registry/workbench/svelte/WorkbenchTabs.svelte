<script lang="ts">
  import X from "@lucide/svelte/icons/x";
  import { TabsList, TabsTab } from "@ui-sdk/svelte/tabs";
  import type { WorkbenchSurface } from "./Workbench.svelte";

  let { tabs, active, closable, label, tabId, draggable, onClose, onDrag }: {
    tabs: WorkbenchSurface[];
    active: string | null;
    closable: (id: string) => boolean;
    label?: string;
    tabId?: (id: string) => string;
    draggable?: boolean;
    onClose: (id: string) => void;
    onDrag: (event: PointerEvent, id: string) => void;
  } = $props();
</script>

<TabsList aria-label={label}>
  {#snippet render({ props: part, state, children: inner })}<div {...part} data-slot="workbench-tabs">{@render inner?.(state)}</div>{/snippet}
  {#each tabs as item (item.id)}
    <div data-slot="workbench-tab" data-active={item.id === active ? "" : undefined} data-closable={closable(item.id) ? "" : undefined}>
      <TabsTab value={item.id}>
        {#snippet render({ props: part, state, children: inner })}
          <button
            {...part}
            {...(tabId ? { id: tabId(item.id) } : {})}
            data-slot="workbench-tab-button"
            data-tab={item.id}
            data-draggable={draggable ? "" : undefined}
            onauxclick={(event: MouseEvent) => event.button === 1 && closable(item.id) && onClose(item.id)}
            onpointerdown={(event: PointerEvent) => draggable && onDrag(event, item.id)}
          >{@render inner?.(state)}</button>
        {/snippet}
        <item.icon data-slot="workbench-tab-icon" aria-hidden="true" />
        <span>{item.label}</span>
      </TabsTab>
      {#if closable(item.id)}
        <button type="button" data-slot="workbench-tab-close" aria-label={`Close ${item.label}`} onclick={() => onClose(item.id)}>
          <X aria-hidden="true" />
        </button>
      {/if}
    </div>
  {/each}
</TabsList>
