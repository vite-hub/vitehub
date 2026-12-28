"use client";

import "../../core/vitehub.css";
import "../sidebar.css";
import "../footer.css";
import { Drawer, DrawerBackdrop, DrawerContent, DrawerTitle } from "@ui-sdk/react/drawer";
import { PanelLeft } from "lucide-react";
import { createContext, useContext, useEffect, useState } from "react";
import type { ComponentProps, HTMLAttributes } from "react";
import type { NoEmits } from "../../core/contract.ts";
import { renderSlot, useModel } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { isSidebarShortcut, sidebarContextError, watchSidebarMobile } from "../core.ts";
import type * as Contract from "../types.ts";

export interface SidebarContext {
  collapsed: boolean;
  openMobile: boolean;
  isMobile: boolean;
  toggle: () => void;
  setCollapsed: (collapsed: boolean) => void;
  setOpenMobile: (open: boolean) => void;
}

const Context = createContext<SidebarContext | null>(null);

export function useSidebar(): SidebarContext {
  const context = useContext(Context);
  if (!context) throw new Error(sidebarContextError);
  return context;
}

type Rest<Tag extends "div" | "nav" | "button" | "a" | "main" | "ul" | "li" | "hr"> = Omit<ComponentProps<Tag>, "children">;

export type SidebarProviderProps = ReactProps<Contract.SidebarProviderProps, Contract.SidebarProviderEmits, Contract.SidebarProviderSlots> & Rest<"div">;

export function SidebarProvider({ collapsed: controlled, defaultCollapsed = false, openMobile: controlledMobile, onCollapsedChange, onOpenMobileChange, onKeyDown, children, ...rest }: SidebarProviderProps) {
  const [collapsed, setCollapsed] = useModel(controlled, defaultCollapsed, onCollapsedChange);
  const [openMobile, setOpenMobile] = useModel(controlledMobile, false, onOpenMobileChange);
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => watchSidebarMobile(setIsMobile), []);
  const toggle = () => (isMobile ? setOpenMobile(!openMobile) : setCollapsed(!collapsed));
  return (
    <Context value={{ collapsed, openMobile, isMobile, toggle, setCollapsed, setOpenMobile }}>
      <div
        {...rest}
        data-slot="sidebar-wrapper"
        data-collapsed={collapsed ? "" : undefined}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (!isSidebarShortcut(event.nativeEvent)) return;
          event.preventDefault();
          toggle();
        }}
      >
        {renderSlot(children, { isMobile, closeMobile: () => setOpenMobile(false) })}
      </div>
    </Context>
  );
}

export type SidebarProps = ReactProps<Contract.SidebarProps, NoEmits, Contract.SidebarSlots> & Rest<"div">;

export function Sidebar({ side = "left", collapsible = "icon", label = "Navigation", children, ...rest }: SidebarProps) {
  const { collapsed, isMobile, openMobile, setOpenMobile } = useSidebar();
  const isCollapsed = collapsible !== "none" && collapsed;
  if (isMobile && collapsible !== "none") {
    return (
      <Drawer open={openMobile} onOpenChange={setOpenMobile} side={side}>
        <DrawerBackdrop render={<div data-slot="sidebar-overlay" />} />
        <DrawerContent aria-label={label} render={<div data-slot="sidebar-sheet" />}>
          <DrawerTitle render={<h2 data-slot="sidebar-title" />}>{label}</DrawerTitle>
          {children}
        </DrawerContent>
      </Drawer>
    );
  }
  return (
    <div {...rest} data-slot="sidebar" data-side={side} data-collapsible={collapsible} data-collapsed={isCollapsed ? "" : undefined}>
      <div data-slot="sidebar-gap" />
      <nav data-slot="sidebar-container" aria-label={label} inert={isCollapsed && collapsible === "offcanvas"}>
        <div data-slot="sidebar-inner">{children}</div>
      </nav>
    </div>
  );
}

export type SidebarTriggerProps = ReactProps<Contract.SidebarTriggerProps, NoEmits, Contract.SidebarTriggerSlots> & Rest<"button">;

export function SidebarTrigger({ label = "Toggle sidebar", icon, onClick, ...rest }: SidebarTriggerProps) {
  const { collapsed, isMobile, openMobile, toggle } = useSidebar();
  return (
    <button {...rest} type="button" data-slot="sidebar-trigger" aria-label={label} aria-keyshortcuts="Control+B Meta+B" aria-expanded={isMobile ? openMobile : !collapsed} onClick={(event) => { onClick?.(event); toggle(); }}>
      {icon ?? <PanelLeft aria-hidden="true" />}
    </button>
  );
}

export type SidebarMenuButtonProps = ReactProps<Contract.SidebarMenuButtonProps, NoEmits, Contract.SidebarMenuButtonSlots> & Omit<HTMLAttributes<HTMLElement>, "children">;

export function SidebarMenuButton({ href, isActive = false, size = "md", disabled = false, render, children, ...rest }: SidebarMenuButtonProps) {
  const part = { ...rest, "data-slot": "sidebar-menu-button", "data-active": isActive ? "" : undefined, "data-size": size, "aria-current": isActive ? ("page" as const) : undefined };
  if (render !== undefined) return renderSlot(render, { props: { ...part, href } });
  if (href !== undefined && !disabled) return <a {...part} href={href}>{children}</a>;
  return <button {...part} type="button" disabled={disabled || undefined}>{children}</button>;
}

export type SidebarMenuSubButtonProps = ReactProps<Contract.SidebarMenuSubButtonProps, NoEmits, Contract.SidebarMenuSubButtonSlots> & Omit<HTMLAttributes<HTMLElement>, "children">;

export function SidebarMenuSubButton({ href, isActive = false, disabled = false, render, children, ...rest }: SidebarMenuSubButtonProps) {
  const part = { ...rest, "data-slot": "sidebar-menu-sub-button", "data-active": isActive ? "" : undefined, "aria-current": isActive ? ("page" as const) : undefined };
  if (render !== undefined) return renderSlot(render, { props: { ...part, href } });
  if (href !== undefined && !disabled) return <a {...part} href={href}>{children}</a>;
  return <button {...part} type="button" disabled={disabled || undefined}>{children}</button>;
}

export type SidebarFooterProps = ReactProps<Contract.SidebarFooterProps, NoEmits, Contract.SidebarFooterSlots> & Rest<"div">;

export function SidebarFooter({ stacked = false, actions, trailing, children, ...rest }: SidebarFooterProps) {
  return (
    <div {...rest} data-slot="sidebar-footer">
      {children}
      {(actions || trailing) && (
        <div data-slot="sidebar-footer-actions" data-stacked={stacked ? "" : undefined}>
          {actions}
          {trailing && <div data-slot="sidebar-footer-trailing">{trailing}</div>}
        </div>
      )}
    </div>
  );
}

export type SidebarGroupLabelProps = ReactProps<Contract.SidebarGroupLabelProps, NoEmits, Contract.SidebarGroupLabelSlots> & Rest<"div">;

export function SidebarGroupLabel({ label, children, ...rest }: SidebarGroupLabelProps) {
  return <div {...rest} data-slot="sidebar-group-label">{children ?? label}</div>;
}

export const SidebarInset = (props: ComponentProps<"main">) => <main {...props} data-slot="sidebar-inset" />;
export const SidebarHeader = (props: ComponentProps<"div">) => <div {...props} data-slot="sidebar-header" />;
export const SidebarContent = (props: ComponentProps<"div">) => <div {...props} data-slot="sidebar-content" />;
export const SidebarGroup = (props: ComponentProps<"div">) => <div {...props} data-slot="sidebar-group" />;
export const SidebarGroupContent = (props: ComponentProps<"div">) => <div {...props} data-slot="sidebar-group-content" />;
export const SidebarMenu = (props: ComponentProps<"ul">) => <ul {...props} data-slot="sidebar-menu" />;
export const SidebarMenuItem = (props: ComponentProps<"li">) => <li {...props} data-slot="sidebar-menu-item" />;
export const SidebarMenuBadge = (props: ComponentProps<"div">) => <div {...props} data-slot="sidebar-menu-badge" />;
export const SidebarMenuSub = (props: ComponentProps<"ul">) => <ul {...props} data-slot="sidebar-menu-sub" />;
export const SidebarMenuSubItem = (props: ComponentProps<"li">) => <li {...props} data-slot="sidebar-menu-sub-item" />;
export const SidebarSeparator = (props: Rest<"hr">) => <hr {...props} data-slot="sidebar-separator" />;
