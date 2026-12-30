"use client";

import "../../core/vitehub.css";
import "../time-input.css";
import { TimeInput as TimeInputPart } from "@ui-sdk/react/time-input";
import type { ComponentProps } from "react";
import type { ReactProps } from "../../core/react/props.ts";
import type { TimeInputEmits, TimeInputProps as TimeInputContract } from "../types.ts";

type Contract = ReactProps<TimeInputContract, TimeInputEmits>;

export type TimeInputProps = Contract & Omit<ComponentProps<typeof TimeInputPart>, keyof Contract>;

export function TimeInput({ size = "md", variant = "outline", invalid = false, disabled = false, readOnly = false, required = false, ...rest }: TimeInputProps) {
  return <TimeInputPart {...rest} disabled={disabled || undefined} readOnly={readOnly || undefined} required={required || undefined} data-size={size} data-variant={variant} {...(invalid ? { "aria-invalid": true, "data-invalid": "" } : {})} />;
}
