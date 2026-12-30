"use client";

import "../../core/vitehub.css";
import "../textarea.css";
import { Textarea as TextareaPart } from "@ui-sdk/react/textarea";
import type { ComponentProps } from "react";
import type { ReactProps } from "../../core/react/props.ts";
import type { TextareaProps as TextareaContract } from "../types.ts";

export type TextareaProps = ReactProps<TextareaContract, { "update:modelValue": [value: string] }> & Omit<ComponentProps<typeof TextareaPart>, "value" | "defaultValue" | "onValueChange" | "disabled">;

export function Textarea({ invalid = false, disabled = false, ...rest }: TextareaProps) {
  return <TextareaPart {...rest} {...(invalid ? { "aria-invalid": true, "data-invalid": "" } : {})} data-slot="textarea" disabled={disabled || undefined} />;
}
