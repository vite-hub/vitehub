"use client";

import "../../core/vitehub.css";
import "../command.css";
import { CommandEmpty as CommandEmptyPart, CommandGroupLabel, CommandGroup as CommandGroupPart, CommandInput as CommandInputPart, CommandItem as CommandItemPart, CommandList as CommandListPart, Command as CommandRoot, CommandSeparator as CommandSeparatorPart, CommandShortcut as CommandShortcutPart } from "@ui-sdk/react/command";
import { Dialog, DialogBackdrop, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Search } from "lucide-react";
import type { ComponentProps } from "react";
import type { NoEmits } from "../../core/contract.ts";
import { useModel } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { CommandDialogEmits, CommandDialogProps as CommandDialogContract, CommandDialogSlots, CommandEmits, CommandEmptyProps as CommandEmptyContract, CommandEmptySlots, CommandGroupProps as CommandGroupContract, CommandGroupSlots, CommandInputProps as CommandInputContract, CommandInputSlots, CommandItemProps as CommandItemContract, CommandProps as CommandContract } from "../types.ts";

export type CommandProps = ReactProps<CommandContract, CommandEmits> & Omit<ComponentProps<typeof CommandRoot>, "query" | "defaultQuery" | "onQueryChange" | "onAction">;
export type CommandInputProps = ReactProps<CommandInputContract, NoEmits, CommandInputSlots> & Omit<ComponentProps<typeof CommandInputPart>, keyof CommandInputContract>;
export type CommandEmptyProps = ReactProps<CommandEmptyContract, NoEmits, CommandEmptySlots> & Omit<ComponentProps<typeof CommandEmptyPart>, "children">;
export type CommandGroupProps = ReactProps<CommandGroupContract, NoEmits, CommandGroupSlots> & Omit<ComponentProps<typeof CommandGroupPart>, "children">;
export type CommandItemProps = ReactProps<CommandItemContract> & Omit<ComponentProps<typeof CommandItemPart>, keyof CommandItemContract>;
export type CommandDialogProps = ReactProps<CommandDialogContract, CommandDialogEmits, CommandDialogSlots>;

export function Command({ onAction, ...rest }: CommandProps) {
  return <CommandRoot {...rest} data-slot="command" onAction={(value) => onAction?.({ value })} />;
}

export function CommandDialog({ open, defaultOpen = false, title = "Command palette", description = "Search for a command to run.", onOpenChange, onAction, trigger, children }: CommandDialogProps) {
  const [shown, setShown] = useModel(open, defaultOpen, onOpenChange);
  return (
    <Dialog open={shown} onOpenChange={setShown}>
      {trigger}
      <DialogBackdrop data-slot="dialog-backdrop" />
      <DialogContent render={<div data-slot="command-dialog" />}>
        <DialogTitle render={<h2 data-slot="command-dialog-title" />}>{title}</DialogTitle>
        <DialogDescription render={<p data-slot="command-dialog-description" />}>{description}</DialogDescription>
        <Command
          onAction={(event) => {
            onAction?.(event);
            setShown(false);
          }}
        >
          {children}
        </Command>
      </DialogContent>
    </Dialog>
  );
}

export function CommandInput({ label = "Search commands", placeholder = "Type a command or search…", icon, ...rest }: CommandInputProps) {
  return (
    <div data-slot="command-input-wrapper">
      {icon ?? <Search aria-hidden="true" />}
      <CommandInputPart {...rest} data-slot="command-input" aria-label={label} placeholder={placeholder} />
    </div>
  );
}

export function CommandList(props: ComponentProps<typeof CommandListPart>) {
  return <CommandListPart {...props} data-slot="command-list" />;
}

export function CommandEmpty({ label = "No results found.", children, ...rest }: CommandEmptyProps) {
  return <CommandEmptyPart {...rest} data-slot="command-empty">{children ?? label}</CommandEmptyPart>;
}

export function CommandGroup({ heading, children, ...rest }: CommandGroupProps) {
  return (
    <CommandGroupPart {...rest} data-slot="command-group">
      {heading ? <CommandGroupLabel data-slot="command-group-label">{heading}</CommandGroupLabel> : null}
      {children}
    </CommandGroupPart>
  );
}

export function CommandItem({ disabled = false, ...rest }: CommandItemProps) {
  return <CommandItemPart {...rest} data-slot="command-item" disabled={disabled || undefined} />;
}

export function CommandSeparator(props: ComponentProps<typeof CommandSeparatorPart>) {
  return <CommandSeparatorPart {...props} data-slot="command-separator" />;
}

export function CommandShortcut(props: ComponentProps<typeof CommandShortcutPart>) {
  return <CommandShortcutPart {...props} data-slot="command-shortcut" />;
}
