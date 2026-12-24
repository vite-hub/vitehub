import "../../core/vitehub.css";
import "../icon.css";
import type { HTMLAttributes } from "react";
import type { NoEmits } from "../../core/contract.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { IconProps as IconContract, IconSlots } from "../types.ts";

export type IconProps = ReactProps<IconContract, NoEmits, IconSlots> & Omit<HTMLAttributes<HTMLSpanElement>, "children">;

export function Icon({ size = "md", label, ...rest }: IconProps) {
  return <span {...rest} data-slot="icon" data-size={size} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : "true"} />;
}
