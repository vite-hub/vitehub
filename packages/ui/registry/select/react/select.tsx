"use client";

import "../../core/vitehub.css";
import "../select.css";
import { Select as SelectPart, SelectContent as SelectContentPart, SelectItem as SelectItemPart, SelectItemIndicator, SelectTrigger as SelectTriggerPart, SelectValue as SelectValuePart } from "@ui-sdk/react/select";
import { Check, ChevronDown } from "lucide-react";
import type { ComponentProps } from "react";
import type { NoEmits } from "../../core/contract.ts";
import { useModel } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { SelectContentProps as SelectContentContract, SelectContentSlots, SelectEmits, SelectItemProps as SelectItemContract, SelectItemSlots, SelectItemValue, SelectProps as SelectContract, SelectSlots, SelectTriggerProps as SelectTriggerContract, SelectTriggerSlots, SelectValueProps as SelectValueContract } from "../types.ts";

type RootContract = ReactProps<SelectContract, SelectEmits, SelectSlots>;
type TriggerContract = ReactProps<SelectTriggerContract, NoEmits, SelectTriggerSlots>;
type ContentContract = ReactProps<SelectContentContract, NoEmits, SelectContentSlots>;
type ItemContract = ReactProps<SelectItemContract, NoEmits, SelectItemSlots>;

export type SelectTriggerProps = TriggerContract & Omit<ComponentProps<typeof SelectTriggerPart>, keyof TriggerContract>;
export type SelectProps = RootContract & Omit<SelectTriggerProps, keyof RootContract>;
export type SelectValueProps = SelectValueContract & Omit<ComponentProps<typeof SelectValuePart>, keyof SelectValueContract>;
export type SelectContentProps = ContentContract & Omit<ComponentProps<typeof SelectContentPart>, keyof ContentContract>;
export type SelectItemProps = ItemContract & Omit<ComponentProps<typeof SelectItemPart<SelectItemValue>>, keyof ItemContract>;

const toValue = (value: unknown) => (value === "" ? "" : `${typeof value}:${String(value)}`);

export function Select({ value, defaultValue, open, defaultOpen = false, items, placeholder, size = "md", variant = "outline", invalid = false, disabled = false, required = false, name, onValueChange, onOpenChange, children, ...rest }: SelectProps) {
  const options = items?.map((item) => (typeof item === "string" ? { label: item, value: item } : item));
  const [current, setCurrent] = useModel<SelectItemValue | null>(value, defaultValue ?? null, onValueChange);
  return (
    <SelectPart
      value={value}
      defaultValue={defaultValue}
      onValueChange={setCurrent}
      open={open}
      defaultOpen={defaultOpen || undefined}
      onOpenChange={onOpenChange}
      items={options}
      itemToValue={toValue}
      placeholder={placeholder}
      disabled={disabled || undefined}
      required={required || undefined}
      name={name ? "" : undefined}
    >
      {children ?? (
        <>
          <SelectTrigger {...rest} size={size} variant={variant} invalid={invalid}><SelectValue /></SelectTrigger>
          <SelectContent>
            {options?.map((item) => <SelectItem key={item.value} {...item} />)}
          </SelectContent>
        </>
      )}
      {name ? <input type="hidden" name={name} value={String(current ?? "")} disabled={disabled} /> : null}
    </SelectPart>
  );
}

export function SelectTrigger({ size = "md", variant = "outline", invalid = false, icon, children, ...rest }: SelectTriggerProps) {
  return (
    <SelectTriggerPart {...rest} data-size={size} data-variant={variant} {...(invalid ? { "aria-invalid": true, "data-invalid": "" } : {})}>
      {children}
      {icon ?? <ChevronDown aria-hidden="true" data-slot="select-trigger-icon" />}
    </SelectTriggerPart>
  );
}

export function SelectValue(props: SelectValueProps) {
  return <SelectValuePart {...props} />;
}

export function SelectContent({ side = "bottom", align = "start", sideOffset = 4, ...rest }: SelectContentProps) {
  return <SelectContentPart {...rest} side={side} align={align} sideOffset={sideOffset} />;
}

export function SelectItem({ value, label, description, disabled = false, children, ...rest }: SelectItemProps) {
  return (
    <SelectItemPart {...rest} value={value} label={label} disabled={disabled || undefined}>
      <span data-slot="select-item-label">
        {children ?? label ?? String(value)}
        {description ? <span data-slot="select-item-description">{description}</span> : null}
      </span>
      <SelectItemIndicator><Check aria-hidden="true" /></SelectItemIndicator>
    </SelectItemPart>
  );
}
