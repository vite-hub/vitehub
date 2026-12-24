<script lang="ts">
  import { Drawer, DrawerBackdrop, DrawerContent, DrawerTitle } from "@ui-sdk/svelte/drawer";
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { SidebarProps, SidebarSlots } from "../types.ts";
  import { useSidebar } from "./context.ts";

  let { side = "left", collapsible = "icon", label = "Navigation", children, ...rest }: SvelteProps<SidebarProps, NoEmits, SidebarSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
  const sidebar = useSidebar();
  const isCollapsed = $derived(collapsible !== "none" && sidebar.collapsed);
</script>

{#if sidebar.isMobile && collapsible !== "none"}
  <Drawer bind:open={() => sidebar.openMobile, (open) => { sidebar.openMobile = open; }} {side}>
    <DrawerBackdrop>
      {#snippet render({ props: part })}<div {...part} data-slot="sidebar-overlay"></div>{/snippet}
    </DrawerBackdrop>
    <DrawerContent aria-label={label}>
      {#snippet render({ props: part, state, children: inner })}<div {...part} data-slot="sidebar-sheet">{@render inner?.(state)}</div>{/snippet}
      <DrawerTitle>
        {#snippet render({ props: part, state, children: inner })}<h2 {...part} data-slot="sidebar-title">{@render inner?.(state)}</h2>{/snippet}
        {label}
      </DrawerTitle>
      {@render children?.()}
    </DrawerContent>
  </Drawer>
{:else}
  <div {...rest} data-slot="sidebar" data-side={side} data-collapsible={collapsible} data-collapsed={isCollapsed ? "" : undefined}>
    <div data-slot="sidebar-gap"></div>
    <nav data-slot="sidebar-container" aria-label={label} inert={isCollapsed && collapsible === "offcanvas"}>
      <div data-slot="sidebar-inner">{@render children?.()}</div>
    </nav>
  </div>
{/if}
