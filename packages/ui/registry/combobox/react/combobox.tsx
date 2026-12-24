"use client";

import "../../core/vitehub.css";
import "../combobox.css";
import { Combobox as ComboboxPart, ComboboxChip, ComboboxChipRemove, ComboboxChips, ComboboxContent as ComboboxContentPart, ComboboxCreate as ComboboxCreatePart, ComboboxEmpty as ComboboxEmptyPart, ComboboxInput as ComboboxInputPart, ComboboxItem as ComboboxItemPart, ComboboxItemIndicator, ComboboxList as ComboboxListPart, ComboboxTrigger, ComboboxValue } from "@ui-sdk/react/combobox";
import { Check, ChevronDown, Plus, X } from "lucide-react";
import { createContext, useContext } from "react";
import type { ComponentProps } from "react";
import type { NoEmits } from "../../core/contract.ts";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { ComboboxContentProps as ComboboxContentContract, ComboboxContentSlots, ComboboxCreateEmits, ComboboxCreateProps as ComboboxCreateContract, ComboboxCreateSlots, ComboboxEmits, ComboboxEmptyProps as ComboboxEmptyContract, ComboboxEmptySlots, ComboboxInputProps as ComboboxInputContract, ComboboxInputSlots, ComboboxItemProps as ComboboxItemContract, ComboboxItemSlots, ComboboxListSlots, ComboboxProps as ComboboxContract, ComboboxSlots } from "../types.ts";

type RootContract = ReactProps<ComboboxContract, ComboboxEmits, ComboboxSlots>;
type InputContract = ReactProps<ComboboxInputContract, NoEmits, ComboboxInputSlots>;
type ContentContract = ReactProps<ComboboxContentContract, NoEmits, ComboboxContentSlots>;
type ItemContract = ReactProps<ComboboxItemContract, NoEmits, ComboboxItemSlots>;
type EmptyContract = ReactProps<ComboboxEmptyContract, NoEmits, ComboboxEmptySlots>;
type CreateContract = ReactProps<ComboboxCreateContract, ComboboxCreateEmits, ComboboxCreateSlots>;
type ListContract = ReactProps<NoEmits, NoEmits, ComboboxListSlots>;

export type ComboboxInputProps = InputContract & Omit<ComponentProps<typeof ComboboxInputPart>, keyof InputContract>;
export type ComboboxProps = RootContract & Omit<ComboboxInputProps, keyof RootContract>;
export type ComboboxContentProps = ContentContract & Omit<ComponentProps<typeof ComboboxContentPart>, keyof ContentContract>;
export type ComboboxListProps = ListContract & Omit<ComponentProps<typeof ComboboxListPart>, keyof ListContract>;
export type ComboboxItemProps = ItemContract & Omit<ComponentProps<typeof ComboboxItemPart<string>>, keyof ItemContract>;
export type ComboboxEmptyProps = EmptyContract & Omit<ComponentProps<typeof ComboboxEmptyPart>, keyof EmptyContract>;
export type ComboboxCreateProps = CreateContract & Omit<ComponentProps<typeof ComboboxCreatePart>, keyof CreateContract>;

const MultipleContext = createContext(false);
const valuesOf = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);

export function Combobox({ value, defaultValue, onValueChange, open, defaultOpen = false, onOpenChange, items, multiple = false, placeholder, creatable = false, createLabel = "Create", emptyLabel = "No results", size = "md", invalid = false, disabled = false, required = false, name, onCreate, children, ...rest }: ComboboxProps) {
  const options = items?.map((item) => (typeof item === "string" ? { label: item, value: item } : item));
  return (
    <MultipleContext value={multiple}>
      <ComboboxPart<string, boolean>
        value={value}
        defaultValue={defaultValue ?? undefined}
        onValueChange={onValueChange}
        open={open}
        defaultOpen={defaultOpen || undefined}
        onOpenChange={onOpenChange}
        multiple={multiple}
        items={children ? undefined : options}
        disabled={disabled || undefined}
        required={required || undefined}
        name={name}
      >
        {children ?? (
          <>
            <ComboboxInput {...rest} placeholder={placeholder} size={size} invalid={invalid} />
            <ComboboxContentPart side="bottom" align="start" sideOffset={5} alignOffset={-1}>
              {creatable ? null : <ComboboxEmpty label={emptyLabel} />}
              <ComboboxList>
                {options?.map((item) => <ComboboxItem key={item.value} {...item} />)}
                {creatable ? <ComboboxCreate label={createLabel} onCreate={onCreate} /> : null}
              </ComboboxList>
            </ComboboxContentPart>
          </>
        )}
      </ComboboxPart>
    </MultipleContext>
  );
}

export function ComboboxInput({ placeholder, size = "md", invalid = false, removeLabel = "Remove", triggerLabel = "Show options", icon, ...rest }: ComboboxInputProps) {
  const multiple = useContext(MultipleContext);
  const input = <ComboboxInputPart {...rest} {...(invalid ? { "aria-invalid": true, "data-invalid": "" } : {})} placeholder={placeholder} />;
  return (
    <div data-slot="combobox-control" data-size={size} data-invalid={invalid || undefined}>
      {multiple ? (
        <ComboboxChips>
          <ComboboxValue>
            {(state) => valuesOf(state.value).map((chip, index) => (
              <ComboboxChip key={chip} value={chip}>
                <span data-slot="combobox-chip-label">{state.labels[index]}</span>
                <ComboboxChipRemove aria-label={`${removeLabel} ${state.labels[index]}`}><X aria-hidden="true" /></ComboboxChipRemove>
              </ComboboxChip>
            ))}
          </ComboboxValue>
          {input}
        </ComboboxChips>
      ) : <span data-slot="combobox-field">{input}</span>}
      <ComboboxTrigger aria-label={triggerLabel}>{icon ?? <ChevronDown aria-hidden="true" data-slot="combobox-trigger-icon" />}</ComboboxTrigger>
    </div>
  );
}

export function ComboboxContent({ side = "bottom", align = "start", sideOffset = 5, alignOffset = -1, ...rest }: ComboboxContentProps) {
  return <ComboboxContentPart {...rest} side={side} align={align} sideOffset={sideOffset} alignOffset={alignOffset} />;
}

export function ComboboxList(props: ComboboxListProps) {
  return <ComboboxListPart {...props} />;
}

export function ComboboxItem({ value, label, description, disabled = false, children, ...rest }: ComboboxItemProps) {
  return (
    <ComboboxItemPart {...rest} value={value} label={label ?? value} disabled={disabled || undefined}>
      <span data-slot="combobox-item-label">
        {children ?? label ?? value}
        {description ? <span data-slot="combobox-item-description">{description}</span> : null}
      </span>
      <ComboboxItemIndicator><Check aria-hidden="true" /></ComboboxItemIndicator>
    </ComboboxItemPart>
  );
}

export function ComboboxEmpty({ label = "No results", children, ...rest }: ComboboxEmptyProps) {
  return <ComboboxEmptyPart {...rest}>{children ?? label}</ComboboxEmptyPart>;
}

export function ComboboxCreate({ label = "Create", minLength = 1, onCreate, children, ...rest }: ComboboxCreateProps) {
  return (
    <ComboboxCreatePart {...rest} minLength={minLength} onCreate={(query) => onCreate?.({ query })}>
      {(state) => (children ? renderSlot(children, { query: state.query }) : (
        <>
          <Plus aria-hidden="true" />
          <span data-slot="combobox-create-label">{`${label} “${state.query}”`}</span>
        </>
      ))}
    </ComboboxCreatePart>
  );
}
