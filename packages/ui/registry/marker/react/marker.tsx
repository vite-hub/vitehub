import "../../core/vitehub.css";
import "../marker.css";
import type { HTMLAttributes, ReactNode } from "react";
import type { NoEmits } from "../../core/contract.ts";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { MarkerContentSlots, MarkerIconSlots, MarkerProps as MarkerContract, MarkerSeparatorSlots, MarkerSlots } from "../types.ts";

export type MarkerProps = ReactProps<MarkerContract, NoEmits, MarkerSlots<ReactNode>> & Omit<HTMLAttributes<HTMLElement>, "children">;
export type MarkerSeparatorProps = ReactProps<NoEmits, NoEmits, MarkerSeparatorSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;
export type MarkerIconProps = ReactProps<NoEmits, NoEmits, MarkerIconSlots> & Omit<HTMLAttributes<HTMLSpanElement>, "children">;
export type MarkerContentProps = ReactProps<NoEmits, NoEmits, MarkerContentSlots> & Omit<HTMLAttributes<HTMLSpanElement>, "children">;

export function Marker({ variant = "ghost", render, children, ...rest }: MarkerProps) {
  const props = { ...rest, "data-slot": "marker", "data-variant": variant };
  return render ? renderSlot(render, { props, children }) : <div {...props}>{children}</div>;
}

export function MarkerSeparator(props: MarkerSeparatorProps) {
  return <div {...props} data-slot="marker-separator" />;
}

export function MarkerIcon(props: MarkerIconProps) {
  return <span {...props} data-slot="marker-icon" aria-hidden="true" />;
}

export function MarkerContent(props: MarkerContentProps) {
  return <span {...props} data-slot="marker-content" />;
}
