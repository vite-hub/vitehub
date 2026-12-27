<script lang="ts" module>
  import type { Component } from "svelte";
  import type { HTMLAnchorAttributes } from "svelte/elements";
  import type { SvelteProps } from "../../core/svelte/props.ts";
  import type * as Contract from "../types.ts";

  export type AppShellIcon = Component<{ "aria-hidden"?: "true" }>;
  export type AppShellLinkComponent = Component<HTMLAnchorAttributes & { to?: string }>;
  export type AppShellItem = Contract.AppShellItem<AppShellIcon>;
  export type AppShellGroup = Contract.AppShellGroup<AppShellIcon>;
  export type AppShellProps = SvelteProps<Contract.AppShellProps<AppShellIcon, AppShellLinkComponent>, Contract.AppShellEmits, Contract.AppShellSlots>;
</script>

<script lang="ts">
  import "../app-shell.css";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/svelte/collapsible";
  import { untrack } from "svelte";
  import { SvelteMap } from "svelte/reactivity";
  import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel, SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem, SidebarProvider, SidebarTrigger } from "../../sidebar/svelte/index.ts";
  import { hasCurrent, leavesPage } from "../core.ts";

  let { title, heading, groups, current, link: Link, collapsed = $bindable(), defaultCollapsed = false, onCollapsedChange, logo, header, actions, footer, children: body }: AppShellProps = $props();
  const openGroups = new SvelteMap<AppShellItem, boolean>();
  let openMobile = $state(false);

  $effect(() => {
    void current;
    untrack(() => {
      openMobile = false;
    });
  });

  function setGroupOpen(item: AppShellItem, open: boolean, isMobile: boolean) {
    const expands = !isMobile && (collapsed ?? defaultCollapsed);
    if (expands) {
      collapsed = false;
      onCollapsedChange?.(false);
    }
    openGroups.set(item, expands || open);
  }

  function closeOnNavigation(event: MouseEvent, isMobile: boolean, href: string | undefined) {
    if (isMobile && leavesPage(event, href)) openMobile = false;
  }
</script>

{#snippet label(item: AppShellItem)}
  {#if item.icon}<item.icon aria-hidden="true" />{/if}
  <span>{item.title}</span>
{/snippet}

<div data-slot="app-shell">
  <SidebarProvider bind:collapsed bind:openMobile {defaultCollapsed} {onCollapsedChange}>
    {#snippet children({ isMobile })}
      <Sidebar>
        <SidebarHeader>
          <div data-slot="app-shell-brand">
            {@render logo?.()}
            <span data-slot="app-shell-title">{title}</span>
          </div>
        </SidebarHeader>
        <SidebarContent>
          {#each groups as group, index (group.label ?? index)}
            <SidebarGroup>
              {#if group.label}<SidebarGroupLabel label={group.label} />{/if}
              <SidebarMenu>
                {#each group.items as item (item.title)}
                  <SidebarMenuItem>
                    {#if item.children}
                      <Collapsible bind:open={() => openGroups.get(item) ?? hasCurrent(item, current), (open) => setGroupOpen(item, open, isMobile)}>
                        {#snippet render({ props: part, state, children: inner })}<div {...part} data-slot="app-shell-group">{@render inner?.(state)}</div>{/snippet}
                        <CollapsibleTrigger title={item.title}>
                          {#snippet render({ props: part, state, children: inner })}<button {...part} data-slot="sidebar-menu-button">{@render inner?.(state)}</button>{/snippet}
                          {@render label(item)}
                          <ChevronRight data-slot="app-shell-chevron" aria-hidden="true" />
                        </CollapsibleTrigger>
                        <CollapsiblePanel>
                          {#snippet render({ props: part, state, children: inner })}<div {...part} data-slot="app-shell-group-panel">{@render inner?.(state)}</div>{/snippet}
                          <SidebarMenuSub>
                            {#each item.children as child (child.href)}
                              <SidebarMenuSubItem>
                                {#if Link}
                                  <SidebarMenuSubButton href={child.href} isActive={child.href === current}>
                                    {#snippet render({ props })}<Link {...props} to={child.href}><span>{child.title}</span></Link>{/snippet}
                                  </SidebarMenuSubButton>
                                {:else}
                                  <SidebarMenuSubButton href={child.href} isActive={child.href === current} onclick={(event) => closeOnNavigation(event, isMobile, child.href)}>
                                    <span>{child.title}</span>
                                  </SidebarMenuSubButton>
                                {/if}
                              </SidebarMenuSubItem>
                            {/each}
                          </SidebarMenuSub>
                        </CollapsiblePanel>
                      </Collapsible>
                    {:else}
                      {#if Link}
                        <SidebarMenuButton href={item.href} isActive={item.href !== undefined && item.href === current} title={item.title}>
                          {#snippet render({ props })}<Link {...props} to={item.href}>{@render label(item)}</Link>{/snippet}
                        </SidebarMenuButton>
                      {:else}
                        <SidebarMenuButton href={item.href} isActive={item.href !== undefined && item.href === current} title={item.title} onclick={(event) => closeOnNavigation(event, isMobile, item.href)}>
                          {@render label(item)}
                        </SidebarMenuButton>
                      {/if}
                      {#if item.badge !== undefined}<SidebarMenuBadge>{item.badge}</SidebarMenuBadge>{/if}
                    {/if}
                  </SidebarMenuItem>
                {/each}
              </SidebarMenu>
            </SidebarGroup>
          {/each}
        </SidebarContent>
        {#if footer}<SidebarFooter>{@render footer()}</SidebarFooter>{/if}
      </Sidebar>
      <SidebarInset>
        <header data-slot="app-shell-header">
          <SidebarTrigger />
          <div data-slot="app-shell-divider" aria-hidden="true"></div>
          {#if header}{@render header()}{:else}<h1 data-slot="app-shell-heading">{heading}</h1>{/if}
          <div data-slot="app-shell-actions">{@render actions?.()}</div>
        </header>
        <div data-slot="app-shell-body">{@render body?.()}</div>
      </SidebarInset>
    {/snippet}
  </SidebarProvider>
</div>
