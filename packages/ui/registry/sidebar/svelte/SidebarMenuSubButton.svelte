<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import type { NoEmits } from "../../core/contract.ts";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type { SidebarMenuSubButtonProps, SidebarMenuSubButtonSlots } from "../types.ts";

  let { href, isActive = false, disabled = false, render, children, ...rest }: SvelteProps<SidebarMenuSubButtonProps, NoEmits, SidebarMenuSubButtonSlots> & Omit<HTMLAttributes<HTMLElement>, "children"> = $props();
  const part = $derived({ ...rest, "data-slot": "sidebar-menu-sub-button", "data-active": isActive ? "" : undefined, "aria-current": isActive ? ("page" as const) : undefined });
</script>

{#if render}
  {@render render({ props: { ...part, href } })}
{:else if href !== undefined && !disabled}
  <a {...part} {href}>{@render children?.()}</a>
{:else}
  <button {...part} type="button" disabled={disabled || undefined}>{@render children?.()}</button>
{/if}
