"use client";

import "../../core/vitehub.css";
import "../date-input.css";
import { DateInput as DateInputPart } from "@ui-sdk/react/date-input";
import type { ComponentProps } from "react";
import type { ReactProps } from "../../core/react/props.ts";
import type { DateInputEmits, DateInputProps as DateInputContract } from "../types.ts";

type Contract = ReactProps<DateInputContract, DateInputEmits>;

export type DateInputProps = Contract & Omit<ComponentProps<typeof DateInputPart>, keyof Contract>;

export function DateInput({ size = "md", variant = "outline", invalid = false, disabled = false, readOnly = false, required = false, ...rest }: DateInputProps) {
  return <DateInputPart {...rest} disabled={disabled || undefined} readOnly={readOnly || undefined} required={required || undefined} data-size={size} data-variant={variant} {...(invalid ? { "aria-invalid": true, "data-invalid": "" } : {})} />;
}
