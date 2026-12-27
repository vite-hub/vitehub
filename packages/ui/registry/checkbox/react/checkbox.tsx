"use client";

import "../../core/vitehub.css";
import "../checkbox.css";
import { Checkbox as CheckboxPart, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Check, Minus } from "lucide-react";
import { useId } from "react";
import type { ComponentProps } from "react";
import type { NoEmits } from "../../core/contract.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { CheckboxProps as CheckboxContract, CheckboxSlots } from "../types.ts";

export type CheckboxProps = ReactProps<Pick<CheckboxContract, "label">, NoEmits, CheckboxSlots> & Omit<ComponentProps<typeof CheckboxPart>, "children">;

export function Checkbox({ label, description, disabled, children, "aria-describedby": describedBy, ...rest }: CheckboxProps) {
  const descriptionId = useId();
  const labelled = Boolean(label || children);
  const control = (
    <CheckboxPart {...rest} disabled={disabled} aria-describedby={[describedBy, labelled && description ? descriptionId : undefined].filter(Boolean).join(" ") || undefined}>
      <CheckboxIndicator>{(state) => (state.indeterminate ? <Minus aria-hidden="true" /> : <Check aria-hidden="true" />)}</CheckboxIndicator>
    </CheckboxPart>
  );
  if (!labelled) return control;
  return (
    <label data-slot="checkbox-label" data-disabled={disabled || undefined}>
      {control}
      <span data-slot="checkbox-text">
        <span data-slot="checkbox-title">{children ?? label}</span>
        {description ? <span id={descriptionId} data-slot="checkbox-description">{description}</span> : null}
      </span>
    </label>
  );
}
