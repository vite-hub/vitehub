import "../../core/vitehub.css";
import "../status.css";
import type { HTMLAttributes } from "react";
import type { NoEmits } from "../../core/contract.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { StatusProps as StatusContract, StatusSlots } from "../types.ts";

export type StatusProps = ReactProps<StatusContract, NoEmits, StatusSlots> & Omit<HTMLAttributes<HTMLSpanElement>, "children">;
export type StatusIndicatorProps = Omit<HTMLAttributes<HTMLSpanElement>, "children">;
export type StatusLabelProps = HTMLAttributes<HTMLSpanElement>;

export function StatusIndicator(props: StatusIndicatorProps) {
  return <span {...props} data-slot="status-indicator" aria-hidden="true" />;
}

export function StatusLabel(props: StatusLabelProps) {
  return <span {...props} data-slot="status-label" />;
}

export function Status({ tone = "neutral", size = "sm", colored = false, pulse = false, label, children, ...rest }: StatusProps) {
  return (
    <span {...rest} data-slot="status" data-tone={tone} data-size={size} data-colored={colored ? "" : undefined} data-pulse={pulse ? "" : undefined}>
      {children ?? (
        <>
          <StatusIndicator />
          {label ? <StatusLabel>{label}</StatusLabel> : null}
        </>
      )}
    </span>
  );
}
