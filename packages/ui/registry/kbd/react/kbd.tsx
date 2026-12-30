import "../../core/vitehub.css";
import "../kbd.css";
import type { HTMLAttributes } from "react";
import type { NoEmits } from "../../core/contract.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { KbdGroupSlots, KbdProps as KbdContract, KbdSlots } from "../types.ts";

export type KbdProps = ReactProps<KbdContract, NoEmits, KbdSlots> & Omit<HTMLAttributes<HTMLElement>, "children">;
export type KbdGroupProps = ReactProps<NoEmits, NoEmits, KbdGroupSlots> & Omit<HTMLAttributes<HTMLElement>, "children">;

export function Kbd({ size = "md", label, children, ...rest }: KbdProps) {
  return <kbd {...rest} data-slot="kbd" data-size={size}>{children ?? label}</kbd>;
}

export function KbdGroup(props: KbdGroupProps) {
  return <kbd {...props} data-slot="kbd-group" />;
}
