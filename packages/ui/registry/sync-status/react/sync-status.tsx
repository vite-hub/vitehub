"use client";

import "../../core/vitehub.css";
import "../sync-status.css";
import { createContext, useContext } from "react";
import type { ComponentProps } from "react";
import type { NoEmits } from "../../core/contract.ts";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { MorphText } from "../../motion/react/index.ts";
import type { SyncStatusLabelSlots, SyncStatusProps as SyncStatusContract, SyncStatusSlots, SyncStatusValue } from "../types.ts";

const SyncStatusContext = createContext<SyncStatusValue>("loading");
const labels: Record<SyncStatusValue, string> = { error: "Not saved", loading: "Loading", synchronized: "Saved", synchronizing: "Saving" };

export type SyncStatusProps = ReactProps<SyncStatusContract, NoEmits, SyncStatusSlots> & Omit<ComponentProps<"div">, "children">;
export type SyncStatusIndicatorProps = ComponentProps<"span">;
export type SyncStatusLabelProps = ReactProps<NoEmits, NoEmits, SyncStatusLabelSlots> & Omit<ComponentProps<"span">, "children">;

export function SyncStatus({ status, children, ...rest }: SyncStatusProps) {
  return (
    <SyncStatusContext value={status}>
      <div {...rest} data-slot="sync-status" data-status={status} role="status">
        {children === undefined ? <><SyncStatusIndicator /><SyncStatusLabel /></> : renderSlot(children, { status })}
      </div>
    </SyncStatusContext>
  );
}

export function SyncStatusIndicator(rest: SyncStatusIndicatorProps) {
  return <span {...rest} data-slot="sync-status-indicator" data-status={useContext(SyncStatusContext)} aria-hidden="true" />;
}

export function SyncStatusLabel({ children, ...rest }: SyncStatusLabelProps) {
  const status = useContext(SyncStatusContext);
  return <span {...rest} data-slot="sync-status-label" data-status={status}>{children === undefined ? <MorphText text={labels[status]} /> : renderSlot(children, { status })}</span>;
}
