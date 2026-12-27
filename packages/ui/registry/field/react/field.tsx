"use client";

import "../../core/vitehub.css";
import "../field.css";
import { Field as FieldPart, FieldDescription as FieldDescriptionPart, FieldError as FieldErrorPart, FieldLabel as FieldLabelPart } from "@ui-sdk/react/field";
import type { ComponentProps } from "react";
import type { NoEmits } from "../../core/contract.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { FieldDescriptionSlots, FieldErrorSlots, FieldLabelProps as FieldLabelContract, FieldLabelSlots, FieldProps as FieldContract, FieldSlots } from "../types.ts";

export type FieldProps = ReactProps<FieldContract, NoEmits, FieldSlots> & Omit<ComponentProps<typeof FieldPart>, "invalid" | "disabled" | "children">;
export type FieldLabelProps = ReactProps<FieldLabelContract, NoEmits, FieldLabelSlots> & Omit<ComponentProps<typeof FieldLabelPart>, "children">;
export type FieldDescriptionProps = ReactProps<NoEmits, NoEmits, FieldDescriptionSlots> & Omit<ComponentProps<typeof FieldDescriptionPart>, "children">;
export type FieldErrorProps = ReactProps<NoEmits, NoEmits, FieldErrorSlots> & Omit<ComponentProps<typeof FieldErrorPart>, "children">;

export function Field({ invalid = false, disabled = false, ...rest }: FieldProps) {
  return <FieldPart {...rest} data-slot="field" invalid={invalid || undefined} disabled={disabled || undefined} />;
}

export function FieldLabel({ label, children, ...rest }: FieldLabelProps) {
  return <FieldLabelPart {...rest} data-slot="field-label">{children ?? label}</FieldLabelPart>;
}

export function FieldDescription(props: FieldDescriptionProps) {
  return <FieldDescriptionPart {...props} data-slot="field-description" />;
}

export function FieldError(props: FieldErrorProps) {
  return <FieldErrorPart {...props} data-slot="field-error" />;
}
