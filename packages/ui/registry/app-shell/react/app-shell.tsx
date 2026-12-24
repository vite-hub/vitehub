"use client";

import "../app-shell.css";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import type { ComponentType, MouseEvent, ReactNode } from "react";
import type { ReactProps } from "../../core/react/props.ts";
import { useModel } from "../../core/react/props.ts";
import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel, SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem, SidebarProvider, SidebarTrigger } from "../../sidebar/react/index.ts";
import type { SidebarMenuButtonRenderProps } from "../../sidebar/types.ts";
import { hasCurrent, leavesPage } from "../core.ts";
import type * as Contract from "../types.ts";

export type AppShellIcon = ComponentType<{ "aria-hidden"?: "true" }>;
export type AppShellLinkComponent = ComponentType<SidebarMenuButtonRenderProps & { to?: string; children?: ReactNode }>;
export type AppShellItem = Contract.AppShellItem<AppShellIcon>;
export type AppShellGroup = Contract.AppShellGroup<AppShellIcon>;
export type AppShellProps = ReactProps<Contract.AppShellProps<AppShellIcon, AppShellLinkComponent>, Contract.AppShellEmits, Contract.AppShellSlots>;

export function AppShell({ title, heading, groups, current, link: Link, collapsed: controlled, defaultCollapsed = false, onCollapsedChange, logo, header, actions, footer, children }: AppShellProps) {
  const [collapsed, setCollapsed] = useModel(controlled, defaultCollapsed, onCollapsedChange);
  const [openMobile, setOpenMobile] = useState(false);
  const [openGroups, setOpenGroups] = useState(() => new Map<AppShellItem, boolean>());
  useEffect(() => setOpenMobile(false), [current]);

  function setGroupOpen(item: AppShellItem, open: boolean, isMobile: boolean) {
    const expands = !isMobile && collapsed;
    if (expands) setCollapsed(false);
    setOpenGroups(new Map(openGroups).set(item, expands || open));
  }
  const closeOnNavigation = (isMobile: boolean, href: string | undefined) => (event: MouseEvent<HTMLElement>) => {
    if (isMobile && !Link && leavesPage(event, href)) setOpenMobile(false);
  };

  return (
    <div data-slot="app-shell">
      <SidebarProvider collapsed={collapsed} openMobile={openMobile} onCollapsedChange={setCollapsed} onOpenMobileChange={setOpenMobile}>
        {({ isMobile }) => (
          <>
            <Sidebar>
              <SidebarHeader>
                <div data-slot="app-shell-brand">
                  {logo}
                  <span data-slot="app-shell-title">{title}</span>
                </div>
              </SidebarHeader>
              <SidebarContent>
                {groups.map((group, index) => (
                  <SidebarGroup key={group.label ?? index}>
                    {group.label ? <SidebarGroupLabel label={group.label} /> : null}
                    <SidebarMenu>
                      {group.items.map((item) => {
                        const Icon = item.icon;
                        const content = (
                          <>
                            {Icon ? <Icon aria-hidden="true" /> : null}
                            <span>{item.title}</span>
                          </>
                        );
                        return (
                          <SidebarMenuItem key={item.title}>
                            {item.children
                              ? (
                                  <Collapsible open={openGroups.get(item) ?? hasCurrent(item, current)} onOpenChange={(open) => setGroupOpen(item, open, isMobile)} render={<div data-slot="app-shell-group" />}>
                                    <CollapsibleTrigger title={item.title} render={<button data-slot="sidebar-menu-button" />}>
                                      {content}
                                      <ChevronRight data-slot="app-shell-chevron" aria-hidden="true" />
                                    </CollapsibleTrigger>
                                    <CollapsiblePanel render={<div data-slot="app-shell-group-panel" />}>
                                      <SidebarMenuSub>
                                        {item.children.map((child) => (
                                          <SidebarMenuSubItem key={child.href}>
                                            <SidebarMenuSubButton href={child.href} isActive={child.href === current} onClick={closeOnNavigation(isMobile, child.href)} render={Link ? ({ props: row }) => <Link {...row} to={child.href}><span>{child.title}</span></Link> : undefined}>
                                              <span>{child.title}</span>
                                            </SidebarMenuSubButton>
                                          </SidebarMenuSubItem>
                                        ))}
                                      </SidebarMenuSub>
                                    </CollapsiblePanel>
                                  </Collapsible>
                                )
                              : (
                                  <>
                                    <SidebarMenuButton href={item.href} isActive={item.href !== undefined && item.href === current} title={item.title} onClick={closeOnNavigation(isMobile, item.href)} render={Link ? ({ props: row }) => <Link {...row} to={item.href}>{content}</Link> : undefined}>
                                      {content}
                                    </SidebarMenuButton>
                                    {item.badge === undefined ? null : <SidebarMenuBadge>{item.badge}</SidebarMenuBadge>}
                                  </>
                                )}
                          </SidebarMenuItem>
                        );
                      })}
                    </SidebarMenu>
                  </SidebarGroup>
                ))}
              </SidebarContent>
              {footer === undefined ? null : <SidebarFooter>{footer}</SidebarFooter>}
            </Sidebar>
            <SidebarInset>
              <header data-slot="app-shell-header">
                <SidebarTrigger />
                <div data-slot="app-shell-divider" aria-hidden="true" />
                {header ?? <h1 data-slot="app-shell-heading">{heading}</h1>}
                <div data-slot="app-shell-actions">{actions}</div>
              </header>
              <div data-slot="app-shell-body">{children}</div>
            </SidebarInset>
          </>
        )}
      </SidebarProvider>
    </div>
  );
}
