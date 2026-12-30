"use client";

import "../../core/vitehub.css";
import "../tooltip.css";
import { TooltipContent as TooltipContentPart, Tooltip as TooltipRoot, TooltipTrigger as TooltipTriggerPart } from "@ui-sdk/react/tooltip";
import type { ComponentProps } from "react";
import type { ReactProps } from "../../core/react/props.ts";
import type { TooltipContentProps as TooltipContentContract, TooltipEmits, TooltipProps as TooltipContract, TooltipSlots } from "../types.ts";

export type TooltipProps = ReactProps<TooltipContract, TooltipEmits, TooltipSlots>;
export type TooltipContentProps = ReactProps<TooltipContentContract> & Omit<ComponentProps<typeof TooltipContentPart>, keyof TooltipContentContract>;

export function Tooltip({ open, defaultOpen = false, delay, label, onOpenChange, children }: TooltipProps) {
  return (
    <TooltipRoot open={open} defaultOpen={defaultOpen || undefined} delay={delay} onOpenChange={onOpenChange}>
      {children}
      {label ? <TooltipContent>{label}</TooltipContent> : null}
    </TooltipRoot>
  );
}

export function TooltipTrigger(props: ComponentProps<typeof TooltipTriggerPart>) {
  return <TooltipTriggerPart {...props} data-slot="tooltip-trigger" />;
}

export function TooltipContent({ side = "top", sideOffset = 6, ...rest }: TooltipContentProps) {
  return <TooltipContentPart {...rest} data-slot="tooltip-content" side={side} sideOffset={sideOffset} />;
}
