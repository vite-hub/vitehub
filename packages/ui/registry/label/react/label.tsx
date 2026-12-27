"use client";

import "../../core/vitehub.css";
import "../label.css";
import { Label as LabelPart } from "@ui-sdk/react/label";
import type { ComponentProps } from "react";
import type { NoEmits } from "../../core/contract.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { LabelProps as LabelContract, LabelSlots } from "../types.ts";

export type LabelProps = ReactProps<LabelContract, NoEmits, LabelSlots> & Omit<ComponentProps<typeof LabelPart>, "children">;

export function Label({ label, children, ...rest }: LabelProps) {
  return <LabelPart {...rest} data-slot="label">{children ?? label}</LabelPart>;
}
