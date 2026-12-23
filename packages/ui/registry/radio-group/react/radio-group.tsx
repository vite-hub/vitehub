"use client";

import "../../core/vitehub.css";
import "../radio-group.css";
import { Radio, RadioGroup as RadioGroupPart, RadioIndicator } from "@ui-sdk/react/radio";
import { useId } from "react";
import type { ComponentProps } from "react";
import type { NoEmits } from "../../core/contract.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { RadioGroupEmits, RadioGroupItemProps as RadioGroupItemContract, RadioGroupItemSlots, RadioGroupProps as RadioGroupContract, RadioGroupSlots } from "../types.ts";

type GroupContract = ReactProps<RadioGroupContract, RadioGroupEmits, RadioGroupSlots>;
type ItemContract = ReactProps<Omit<RadioGroupItemContract, "description">, NoEmits, RadioGroupItemSlots>;

export type RadioGroupProps = GroupContract & Omit<ComponentProps<typeof RadioGroupPart>, keyof GroupContract>;
export type RadioGroupItemProps = ItemContract & Omit<ComponentProps<"label">, keyof ItemContract>;

export function RadioGroup({ items, orientation = "vertical", variant = "ghost", loop = true, children, ...rest }: RadioGroupProps) {
  return (
    <RadioGroupPart {...rest} loop={loop} aria-orientation={orientation} data-orientation={orientation} data-variant={variant}>
      {children ?? items?.map((item) => (typeof item === "string" ? <RadioGroupItem key={item} value={item} label={item} /> : <RadioGroupItem key={item.value} {...item} />))}
    </RadioGroupPart>
  );
}

export function RadioGroupItem({ value, label, description, disabled, children, ...rest }: RadioGroupItemProps) {
  const descriptionId = useId();
  return (
    <label {...rest} data-slot="radio-group-item" data-disabled={disabled || undefined}>
      <Radio value={value} disabled={disabled} aria-describedby={description ? descriptionId : undefined} render={(part) => <button {...part} data-slot="radio-group-radio" />}>
        <RadioIndicator render={(part) => <span {...part} data-slot="radio-group-indicator" />} />
      </Radio>
      <span data-slot="radio-group-text">
        <span data-slot="radio-group-label">{children ?? label ?? value}</span>
        {description ? <span id={descriptionId} data-slot="radio-group-description">{description}</span> : null}
      </span>
    </label>
  );
}
