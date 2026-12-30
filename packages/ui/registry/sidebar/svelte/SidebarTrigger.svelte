<script lang="ts">
  import PanelLeft from "@lucide/svelte/icons/panel-left";
  import type { HTMLButtonAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { SidebarTriggerProps, SidebarTriggerSlots } from "../types.ts";
  import { useSidebar } from "./context.ts";

  let { label = "Toggle sidebar", icon, onclick, ...rest }: SvelteProps<SidebarTriggerProps, NoEmits, SidebarTriggerSlots> & Omit<HTMLButtonAttributes, "children"> = $props();
  const sidebar = useSidebar();
</script>

<button {...rest} type="button" data-slot="sidebar-trigger" aria-label={label} aria-keyshortcuts="Control+B Meta+B" aria-expanded={sidebar.isMobile ? sidebar.openMobile : !sidebar.collapsed} onclick={(event) => { onclick?.(event); sidebar.toggle(); }}>
  {#if icon}{@render icon()}{:else}<PanelLeft aria-hidden="true" />{/if}
</button>
