<script lang="ts">
  import "../../core/vitehub.css";
  import "../sidebar.css";
  import type { HTMLAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import { isSidebarShortcut, watchSidebarMobile } from "../core.ts";
  import type { SidebarProviderEmits, SidebarProviderProps, SidebarProviderSlots } from "../types.ts";
  import { setSidebar } from "./context.ts";

  let { collapsed = $bindable(), defaultCollapsed = false, openMobile = $bindable(false), onCollapsedChange, onOpenMobileChange, onkeydown, children, ...rest }: SvelteProps<SidebarProviderProps, SidebarProviderEmits, SidebarProviderSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> = $props();
  const isCollapsed = $derived(collapsed ?? defaultCollapsed);
  let isMobile = $state(false);

  function setCollapsed(next: boolean) {
    collapsed = next;
    onCollapsedChange?.(next);
  }

  function setOpenMobile(next: boolean) {
    openMobile = next;
    onOpenMobileChange?.(next);
  }

  function toggle() {
    if (isMobile) setOpenMobile(!openMobile);
    else setCollapsed(!isCollapsed);
  }

  $effect(() => watchSidebarMobile((matches) => {
    isMobile = matches;
  }));

  setSidebar({
    get collapsed() {
      return isCollapsed;
    },
    set collapsed(next) {
      setCollapsed(next);
    },
    get openMobile() {
      return openMobile;
    },
    set openMobile(next) {
      setOpenMobile(next);
    },
    get isMobile() {
      return isMobile;
    },
    toggle,
  });
</script>

<div
  {...rest}
  data-slot="sidebar-wrapper"
  data-collapsed={isCollapsed ? "" : undefined}
  onkeydown={(event) => {
    onkeydown?.(event);
    if (!isSidebarShortcut(event)) return;
    event.preventDefault();
    toggle();
  }}
>
  {@render children?.({ isMobile, closeMobile: () => setOpenMobile(false) })}
</div>
