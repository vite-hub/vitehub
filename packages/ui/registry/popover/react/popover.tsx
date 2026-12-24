"use client";

import "../../core/vitehub.css";
import "../popover.css";
import { PopoverClose as PopoverClosePart, PopoverContent as PopoverContentPart, Popover as PopoverPart, PopoverTrigger as PopoverTriggerPart } from "@ui-sdk/react/popover";
import type { ComponentProps } from "react";
import type { ReactProps } from "../../core/react/props.ts";
import type { PopoverContentProps as PopoverContentContract, PopoverEmits, PopoverProps as PopoverContract, PopoverSlots, PopoverTriggerProps as PopoverTriggerContract } from "../types.ts";

export type PopoverProps = ReactProps<PopoverContract, PopoverEmits, PopoverSlots>;
export type PopoverTriggerProps = ReactProps<PopoverTriggerContract> & Omit<ComponentProps<typeof PopoverTriggerPart>, keyof PopoverTriggerContract>;
export type PopoverContentProps = ReactProps<PopoverContentContract> & Omit<ComponentProps<typeof PopoverContentPart>, keyof PopoverContentContract>;

export function Popover({ open, defaultOpen = false, modal = false, onOpenChange, children }: PopoverProps) {
  return <PopoverPart open={open} defaultOpen={defaultOpen || undefined} modal={modal || undefined} onOpenChange={onOpenChange}>{children}</PopoverPart>;
}

export function PopoverTrigger({ disabled = false, ...rest }: PopoverTriggerProps) {
  return <PopoverTriggerPart {...rest} disabled={disabled || undefined} />;
}

export function PopoverContent({ side = "bottom", align = "center", sideOffset = 8, collisionPadding = 8, ...rest }: PopoverContentProps) {
  return <PopoverContentPart {...rest} side={side} align={align} sideOffset={sideOffset} collisionPadding={collisionPadding} />;
}

export const PopoverClose = PopoverClosePart;
