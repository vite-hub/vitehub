"use client";

import "../../core/vitehub.css";
import "../input.css";
import { Input as InputPart } from "@ui-sdk/react/input";
import type { ComponentProps } from "react";
import type { ReactProps } from "../../core/react/props.ts";
import type { InputProps as InputContract } from "../types.ts";

export type InputProps = ReactProps<InputContract, { "update:modelValue": [value: string] }> & Omit<ComponentProps<typeof InputPart>, "size" | "value" | "defaultValue" | "onValueChange" | "disabled">;

export function Input({ size = "md", invalid = false, disabled = false, ...rest }: InputProps) {
  return <InputPart {...rest} {...(invalid ? { "aria-invalid": true, "data-invalid": "" } : {})} data-slot="input" data-size={size} disabled={disabled || undefined} />;
}
