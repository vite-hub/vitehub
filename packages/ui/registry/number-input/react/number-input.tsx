"use client";

import "../../core/vitehub.css";
import "../number-input.css";
import { NumberInput as NumberInputPart, NumberInputControl, NumberInputDecrement, NumberInputGroup, NumberInputIncrement } from "@ui-sdk/react/number-input";
import { Minus, Plus } from "lucide-react";
import type { ComponentProps } from "react";
import type { ReactProps } from "../../core/react/props.ts";
import type { NumberInputEmits, NumberInputProps as NumberInputContract, NumberInputSlots } from "../types.ts";

type Contract = ReactProps<NumberInputContract, NumberInputEmits, NumberInputSlots>;

export type NumberInputProps = Contract & Omit<ComponentProps<typeof NumberInputControl>, keyof Contract>;

export function NumberInput({ value, defaultValue, onValueChange, min, max, step, placeholder, size = "md", invalid = false, disabled = false, readOnly = false, required = false, name, incrementLabel = "Increase", decrementLabel = "Decrease", "decrement-icon": decrementIcon, "increment-icon": incrementIcon, ...rest }: NumberInputProps) {
  return (
    <NumberInputPart value={value} defaultValue={defaultValue ?? undefined} onValueChange={onValueChange} min={min} max={max} step={step} disabled={disabled || undefined} readOnly={readOnly || undefined} required={required || undefined} name={name} data-size={size} data-invalid={invalid || undefined}>
      <NumberInputGroup>
        <NumberInputDecrement aria-label={decrementLabel}>{decrementIcon ?? <Minus aria-hidden="true" />}</NumberInputDecrement>
        <NumberInputControl {...rest} {...(invalid ? { "aria-invalid": true } : {})} placeholder={placeholder} />
        <NumberInputIncrement aria-label={incrementLabel}>{incrementIcon ?? <Plus aria-hidden="true" />}</NumberInputIncrement>
      </NumberInputGroup>
    </NumberInputPart>
  );
}
