"use client";

import "../../core/vitehub.css";
import "../switch.css";
import { Switch as SwitchPart, SwitchThumb } from "@ui-sdk/react/switch";
import type { ComponentProps } from "react";
import type { NoEmits } from "../../core/contract.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { SwitchProps as SwitchContract, SwitchSlots } from "../types.ts";

export type SwitchProps = ReactProps<Pick<SwitchContract, "label" | "size">, NoEmits, SwitchSlots> & Omit<ComponentProps<typeof SwitchPart>, "children">;

export function Switch({ label, size = "md", disabled, children, ...rest }: SwitchProps) {
  const control = <SwitchPart {...rest} data-size={size} disabled={disabled}><SwitchThumb /></SwitchPart>;
  if (!label && !children) return control;
  return (
    <label data-slot="switch-label" data-disabled={disabled || undefined}>
      {control}
      <span data-slot="switch-text">{children ?? label}</span>
    </label>
  );
}
