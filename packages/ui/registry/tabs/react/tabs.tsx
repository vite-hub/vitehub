"use client";

import "../../core/vitehub.css";
import "../tabs.css";
import { TabsIndicator, TabsList as TabsListPart, TabsPanel, Tabs as TabsRoot, TabsTab } from "@ui-sdk/react/tabs";
import type { ComponentProps } from "react";
import type { NoEmits } from "../../core/contract.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { TabsContentProps as TabsContentContract, TabsEmits, TabsListSlots, TabsProps as TabsContract, TabsTriggerProps as TabsTriggerContract } from "../types.ts";

export type TabsProps = ReactProps<TabsContract, TabsEmits> & Omit<ComponentProps<"div">, "defaultValue">;
export type TabsListProps = ReactProps<NoEmits, NoEmits, TabsListSlots> & Omit<ComponentProps<typeof TabsListPart>, "children">;
export type TabsTriggerProps = ReactProps<TabsTriggerContract> & Omit<ComponentProps<typeof TabsTab>, keyof TabsTriggerContract | "render">;
export type TabsContentProps = ReactProps<TabsContentContract> & Omit<ComponentProps<typeof TabsPanel>, keyof TabsContentContract | "render">;

export function Tabs({ value, defaultValue, orientation = "horizontal", onValueChange, ...rest }: TabsProps) {
  return (
    <TabsRoot
      {...rest}
      data-slot="tabs"
      value={value}
      defaultValue={defaultValue}
      orientation={orientation}
      onValueChange={(next) => {
        if (next !== null) onValueChange?.(next);
      }}
    />
  );
}

export function TabsList({ children, ...rest }: TabsListProps) {
  return (
    <TabsListPart {...rest} data-slot="tabs-list">
      {children}
      <TabsIndicator data-slot="tabs-indicator" />
    </TabsListPart>
  );
}

export function TabsTrigger({ disabled = false, ...rest }: TabsTriggerProps) {
  return <TabsTab {...rest} disabled={disabled || undefined} render={<button data-slot="tabs-trigger" />} />;
}

export function TabsContent(props: TabsContentProps) {
  return <TabsPanel {...props} render={<div data-slot="tabs-content" />} />;
}
