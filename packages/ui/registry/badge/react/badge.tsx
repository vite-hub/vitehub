import "../../core/vitehub.css";
import "../badge.css";
import type { HTMLAttributes } from "react";
import type { NoEmits } from "../../core/contract.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { BadgeProps as BadgeContract, BadgeSlots } from "../types.ts";

export type BadgeProps = ReactProps<BadgeContract, NoEmits, BadgeSlots> & Omit<HTMLAttributes<HTMLSpanElement>, "children">;

export function Badge({ tone = "neutral", variant = "soft", size = "md", label, icon, children, ...rest }: BadgeProps) {
  return (
    <span {...rest} data-slot="badge" data-tone={tone} data-variant={variant} data-size={size}>
      {icon}
      {children ?? label}
    </span>
  );
}
