"use client";

import "../../core/vitehub.css";
import "../sheet.css";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerDescription, DrawerTitle, DrawerTrigger } from "@ui-sdk/react/drawer";
import { X } from "lucide-react";
import type { ComponentProps } from "react";
import type { NoEmits } from "../../core/contract.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { SheetContentProps as SheetContentContract, SheetContentSlots, SheetEmits, SheetProps as SheetContract, SheetSlots } from "../types.ts";

export type SheetProps = ReactProps<SheetContract, SheetEmits, SheetSlots>;
export type SheetContentProps = ReactProps<SheetContentContract, NoEmits, SheetContentSlots> & Omit<ComponentProps<typeof DrawerContent>, "children" | "render">;

export function Sheet({ open, defaultOpen = false, side = "right", onOpenChange, children }: SheetProps) {
  return <Drawer open={open} defaultOpen={defaultOpen || undefined} side={side} onOpenChange={onOpenChange}>{children}</Drawer>;
}

export function SheetContent({ closeLabel = "Close", close, children, ...rest }: SheetContentProps) {
  return (
    <>
      <DrawerBackdrop render={<div data-slot="sheet-overlay" />} />
      <DrawerContent {...rest} render={<div data-slot="sheet-content" />}>
        {children}
        {close === undefined ? <DrawerClose aria-label={closeLabel} render={<button data-slot="sheet-close" />}><X aria-hidden="true" /></DrawerClose> : close}
      </DrawerContent>
    </>
  );
}

export function SheetTrigger(props: Omit<ComponentProps<typeof DrawerTrigger>, "render">) {
  return <DrawerTrigger {...props} render={<button data-slot="sheet-trigger" />} />;
}

export function SheetClose(props: Omit<ComponentProps<typeof DrawerClose>, "render">) {
  return <DrawerClose {...props} render={<button data-slot="sheet-close" />} />;
}

export function SheetTitle(props: Omit<ComponentProps<typeof DrawerTitle>, "render">) {
  return <DrawerTitle {...props} render={<h2 data-slot="sheet-title" />} />;
}

export function SheetDescription(props: Omit<ComponentProps<typeof DrawerDescription>, "render">) {
  return <DrawerDescription {...props} render={<p data-slot="sheet-description" />} />;
}

export function SheetHeader(props: ComponentProps<"div">) {
  return <div {...props} data-slot="sheet-header" />;
}

export function SheetFooter(props: ComponentProps<"div">) {
  return <div {...props} data-slot="sheet-footer" />;
}
