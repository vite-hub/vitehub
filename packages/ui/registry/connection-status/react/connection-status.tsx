"use client";

import "../../core/vitehub.css";
import "../connection-status.css";
import { createContext, useContext, useEffect, useState } from "react";
import type { ComponentProps } from "react";
import type { NoEmits } from "../../core/contract.ts";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { createConnectionState } from "../core.ts";
import type { ConnectionStatusLabelSlots, ConnectionStatusProps as ConnectionStatusContract, ConnectionStatusSlots, ConnectionStatusState } from "../types.ts";

const ConnectionStateContext = createContext<ConnectionStatusState>("connecting");
const labels: Record<ConnectionStatusState, string> = { connected: "Connected", connecting: "Connecting", reconnecting: "Reconnecting" };

export type ConnectionStatusProps = ReactProps<ConnectionStatusContract, NoEmits, ConnectionStatusSlots> & Omit<ComponentProps<"div">, "children">;
export type ConnectionStatusIndicatorProps = ComponentProps<"span">;
export type ConnectionStatusLabelProps = ReactProps<NoEmits, NoEmits, ConnectionStatusLabelSlots> & Omit<ComponentProps<"span">, "children">;

export function ConnectionStatus({ status, delay = 1_500, children, ...rest }: ConnectionStatusProps) {
  const [state, setState] = useState<ConnectionStatusState>(status === "connected" ? "connected" : "connecting");
  const [machine] = useState(() => createConnectionState(status, setState));
  useEffect(() => machine.set(status, delay), [machine, status]);
  useEffect(() => machine.stop, [machine]);
  return (
    <ConnectionStateContext value={state}>
      <div {...rest} data-slot="connection-status" data-status={state} role="status">
        {children === undefined ? <><ConnectionStatusIndicator /><ConnectionStatusLabel /></> : renderSlot(children, { state })}
      </div>
    </ConnectionStateContext>
  );
}

export function ConnectionStatusIndicator(rest: ConnectionStatusIndicatorProps) {
  return <span {...rest} data-slot="connection-status-indicator" data-status={useContext(ConnectionStateContext)} aria-hidden="true" />;
}

export function ConnectionStatusLabel({ children, ...rest }: ConnectionStatusLabelProps) {
  const state = useContext(ConnectionStateContext);
  return <span {...rest} data-slot="connection-status-label" data-status={state}>{children === undefined ? labels[state] : renderSlot(children, { state })}</span>;
}
