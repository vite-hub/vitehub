"use client";

import "../../core/vitehub.css";
import "../trace.css";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { ChevronRight } from "lucide-react";
import type { ComponentProps, HTMLAttributes } from "react";
import type { NoEmits } from "../../core/contract.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { TraceCollapsibleContentSlots, TraceCollapsibleEmits, TraceCollapsibleProps as TraceCollapsibleContract, TraceCollapsibleSlots, TraceCollapsibleTriggerSlots, TraceDescriptionSlots, TraceIconSlots, TraceLineProps as TraceLineContract, TraceLineSlots, TraceSlots, TraceTitleSlots } from "../types.ts";

export type TraceProps = ReactProps<NoEmits, NoEmits, TraceSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;
export type TraceLineProps = ReactProps<TraceLineContract, NoEmits, TraceLineSlots> & Omit<HTMLAttributes<HTMLSpanElement>, "children">;
export type TraceIconProps = ReactProps<NoEmits, NoEmits, TraceIconSlots> & Omit<HTMLAttributes<HTMLSpanElement>, "children">;
export type TraceTitleProps = ReactProps<NoEmits, NoEmits, TraceTitleSlots> & Omit<HTMLAttributes<HTMLSpanElement>, "children">;
export type TraceDescriptionProps = ReactProps<NoEmits, NoEmits, TraceDescriptionSlots> & Omit<HTMLAttributes<HTMLSpanElement>, "children">;
export type TraceCollapsibleProps = ReactProps<TraceCollapsibleContract, TraceCollapsibleEmits, TraceCollapsibleSlots> & Omit<ComponentProps<typeof Collapsible>, keyof TraceCollapsibleContract | "onOpenChange" | "children" | "render">;
export type TraceCollapsibleTriggerProps = ReactProps<NoEmits, NoEmits, TraceCollapsibleTriggerSlots> & Omit<ComponentProps<typeof CollapsibleTrigger>, "children" | "render">;
export type TraceCollapsibleContentProps = ReactProps<NoEmits, NoEmits, TraceCollapsibleContentSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;

export function Trace(props: TraceProps) {
  return <div {...props} data-slot="trace" />;
}

export function TraceLine({ status, ...rest }: TraceLineProps) {
  return <span {...rest} data-slot="trace-line" data-status={status} />;
}

export function TraceIcon(props: TraceIconProps) {
  return <span {...props} data-slot="trace-icon" aria-hidden="true" />;
}

export function TraceTitle(props: TraceTitleProps) {
  return <span {...props} data-slot="trace-title" />;
}

export function TraceDescription(props: TraceDescriptionProps) {
  return <span {...props} data-slot="trace-description" />;
}

export function TraceCollapsible({ open, defaultOpen = false, onOpenChange, children, ...rest }: TraceCollapsibleProps) {
  return <Collapsible {...rest} open={open} defaultOpen={defaultOpen} onOpenChange={(next) => onOpenChange?.(next)} render={<div data-slot="trace-collapsible" />}>{children}</Collapsible>;
}

export function TraceCollapsibleTrigger({ icon, children, ...rest }: TraceCollapsibleTriggerProps) {
  return (
    <CollapsibleTrigger {...rest} render={<button data-slot="trace-collapsible-trigger" />}>
      {children}
      <span data-slot="trace-icon" data-trace-chevron="" aria-hidden="true">{icon ?? <ChevronRight />}</span>
    </CollapsibleTrigger>
  );
}

export function TraceCollapsibleContent({ children, ...rest }: TraceCollapsibleContentProps) {
  return (
    <CollapsiblePanel render={<div data-slot="trace-collapsible-content" />}>
      <div {...rest} data-slot="trace-collapsible-content-inner">{children}</div>
    </CollapsiblePanel>
  );
}
