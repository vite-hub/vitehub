"use client";

import "../../core/vitehub.css";
import "../dropdown-menu.css";
import { Menu, MenuCheckboxItem, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuItemIndicator, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from "@ui-sdk/react/menu";
import { Check, ChevronRight, Circle } from "lucide-react";
import type { ComponentProps } from "react";
import type { NoEmits } from "../../core/contract.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { DropdownMenuCheckboxItemEmits, DropdownMenuCheckboxItemProps as CheckboxItemContract, DropdownMenuCheckboxItemSlots, DropdownMenuContentProps as ContentContract, DropdownMenuEmits, DropdownMenuGroupProps as GroupContract, DropdownMenuGroupSlots, DropdownMenuItemProps as ItemContract, DropdownMenuLabelProps as LabelContract, DropdownMenuProps as MenuContract, DropdownMenuRadioGroupEmits, DropdownMenuRadioGroupProps as RadioGroupContract, DropdownMenuRadioItemProps as RadioItemContract, DropdownMenuRadioItemSlots, DropdownMenuSlots, DropdownMenuSubEmits, DropdownMenuSubProps as SubContract, DropdownMenuSubSlots, DropdownMenuSubTriggerProps as SubTriggerContract, DropdownMenuSubTriggerSlots } from "../types.ts";

export type DropdownMenuProps = ReactProps<MenuContract, DropdownMenuEmits, DropdownMenuSlots>;
export type DropdownMenuContentProps = ReactProps<ContentContract> & Omit<ComponentProps<typeof MenuContent>, keyof ContentContract | "render">;
export type DropdownMenuItemProps = ReactProps<ItemContract> & Omit<ComponentProps<typeof MenuItem>, keyof ItemContract | "render">;
export type DropdownMenuCheckboxItemProps = ReactProps<CheckboxItemContract, DropdownMenuCheckboxItemEmits, DropdownMenuCheckboxItemSlots> & Omit<ComponentProps<typeof MenuCheckboxItem>, keyof CheckboxItemContract | "onCheckedChange" | "children" | "render">;
export type DropdownMenuRadioGroupProps = ReactProps<RadioGroupContract, DropdownMenuRadioGroupEmits> & Omit<ComponentProps<typeof MenuRadioGroup>, "value" | "defaultValue" | "onValueChange" | "render">;
export type DropdownMenuRadioItemProps = ReactProps<RadioItemContract, NoEmits, DropdownMenuRadioItemSlots> & Omit<ComponentProps<typeof MenuRadioItem>, keyof RadioItemContract | "children" | "render">;
export type DropdownMenuGroupProps = ReactProps<GroupContract, NoEmits, DropdownMenuGroupSlots> & Omit<ComponentProps<typeof MenuGroup>, "children" | "render">;
export type DropdownMenuLabelProps = ReactProps<LabelContract> & ComponentProps<"div">;
export type DropdownMenuSubProps = ReactProps<SubContract, DropdownMenuSubEmits, DropdownMenuSubSlots>;
export type DropdownMenuSubTriggerProps = ReactProps<SubTriggerContract, NoEmits, DropdownMenuSubTriggerSlots> & Omit<ComponentProps<typeof MenuSubTrigger>, keyof SubTriggerContract | "children" | "render">;

export function DropdownMenu({ open, defaultOpen = false, onOpenChange, children }: DropdownMenuProps) {
  return <Menu open={open} defaultOpen={defaultOpen || undefined} onOpenChange={onOpenChange}>{children}</Menu>;
}

export function DropdownMenuTrigger(props: Omit<ComponentProps<typeof MenuTrigger>, "render">) {
  return <MenuTrigger {...props} render={<button data-slot="dropdown-menu-trigger" />} />;
}

export function DropdownMenuContent({ side = "bottom", align = "start", sideOffset = 4, ...rest }: DropdownMenuContentProps) {
  return <MenuContent {...rest} side={side} align={align} sideOffset={sideOffset} render={<div data-slot="dropdown-menu-content" />} />;
}

export function DropdownMenuItem({ destructive = false, inset = false, disabled = false, ...rest }: DropdownMenuItemProps) {
  return <MenuItem {...rest} destructive={destructive || undefined} disabled={disabled || undefined} data-inset={inset ? "" : undefined} render={<div data-slot="dropdown-menu-item" />} />;
}

export function DropdownMenuCheckboxItem({ defaultChecked = false, disabled = false, children, ...rest }: DropdownMenuCheckboxItemProps) {
  return (
    <MenuCheckboxItem {...rest} defaultChecked={defaultChecked || undefined} disabled={disabled || undefined} render={<div data-slot="dropdown-menu-checkbox-item" />}>
      <MenuItemIndicator render={<span data-slot="dropdown-menu-item-indicator" />}><Check aria-hidden="true" /></MenuItemIndicator>
      {children}
    </MenuCheckboxItem>
  );
}

export function DropdownMenuRadioGroup(props: DropdownMenuRadioGroupProps) {
  return <MenuRadioGroup {...props} render={<div data-slot="dropdown-menu-radio-group" />} />;
}

export function DropdownMenuRadioItem({ disabled = false, children, ...rest }: DropdownMenuRadioItemProps) {
  return (
    <MenuRadioItem {...rest} disabled={disabled || undefined} render={<div data-slot="dropdown-menu-radio-item" />}>
      <MenuItemIndicator render={<span data-slot="dropdown-menu-item-indicator" />}><Circle data-slot="dropdown-menu-radio-dot" aria-hidden="true" /></MenuItemIndicator>
      {children}
    </MenuRadioItem>
  );
}

export function DropdownMenuGroup({ label, children, ...rest }: DropdownMenuGroupProps) {
  return (
    <MenuGroup {...rest} render={<div data-slot="dropdown-menu-group" />}>
      {label ? <MenuGroupLabel render={<div data-slot="dropdown-menu-label" />}>{label}</MenuGroupLabel> : null}
      {children}
    </MenuGroup>
  );
}

export function DropdownMenuLabel({ inset = false, ...rest }: DropdownMenuLabelProps) {
  return <div {...rest} data-slot="dropdown-menu-label" role="presentation" data-inset={inset ? "" : undefined} />;
}

export function DropdownMenuSeparator(props: Omit<ComponentProps<typeof MenuSeparator>, "render">) {
  return <MenuSeparator {...props} render={<div data-slot="dropdown-menu-separator" />} />;
}

export function DropdownMenuShortcut(props: ComponentProps<"span">) {
  return <span {...props} data-slot="dropdown-menu-shortcut" aria-hidden="true" />;
}

export function DropdownMenuSub({ open, defaultOpen = false, onOpenChange, children }: DropdownMenuSubProps) {
  return <MenuSub open={open} defaultOpen={defaultOpen || undefined} onOpenChange={onOpenChange}>{children}</MenuSub>;
}

export function DropdownMenuSubTrigger({ inset = false, disabled = false, children, ...rest }: DropdownMenuSubTriggerProps) {
  return (
    <MenuSubTrigger {...rest} disabled={disabled || undefined} data-inset={inset ? "" : undefined} render={<div data-slot="dropdown-menu-sub-trigger" />}>
      {children}
      <ChevronRight data-slot="dropdown-menu-sub-icon" aria-hidden="true" />
    </MenuSubTrigger>
  );
}

export function DropdownMenuSubContent(props: Omit<ComponentProps<typeof MenuSubContent>, "render">) {
  return <MenuSubContent {...props} render={<div data-slot="dropdown-menu-sub-content" />} />;
}
