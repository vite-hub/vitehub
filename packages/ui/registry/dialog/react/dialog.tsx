"use client";

import "../../core/vitehub.css";
import "../dialog.css";
import { DialogBackdrop, DialogClose as DialogClosePart, DialogContent as DialogContentPart, DialogDescription as DialogDescriptionPart, Dialog as DialogRoot, DialogTitle as DialogTitlePart, DialogTrigger as DialogTriggerPart } from "@ui-sdk/react/dialog";
import { X } from "lucide-react";
import type { ComponentProps } from "react";
import type { NoEmits } from "../../core/contract.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { DialogContentProps as DialogContentContract, DialogContentSlots, DialogEmits, DialogProps as DialogContract, DialogSlots } from "../types.ts";

export type DialogProps = ReactProps<DialogContract, DialogEmits, DialogSlots>;
export type DialogContentProps = ReactProps<DialogContentContract, NoEmits, DialogContentSlots> & Omit<ComponentProps<typeof DialogContentPart>, "children">;

export function Dialog({ open, defaultOpen = false, onOpenChange, children }: DialogProps) {
  return <DialogRoot open={open} defaultOpen={defaultOpen || undefined} onOpenChange={onOpenChange}>{children}</DialogRoot>;
}

export function DialogContent({ closeLabel = "Close", close, children, ...rest }: DialogContentProps) {
  return (
    <>
      <DialogBackdrop data-slot="dialog-backdrop" />
      <DialogContentPart {...rest} data-slot="dialog-content">
        {children}
        {close === undefined ? <DialogClosePart data-slot="dialog-close" aria-label={closeLabel}><X aria-hidden="true" /></DialogClosePart> : close}
      </DialogContentPart>
    </>
  );
}

export function DialogTrigger(props: ComponentProps<typeof DialogTriggerPart>) {
  return <DialogTriggerPart {...props} data-slot="dialog-trigger" />;
}

export function DialogClose(props: ComponentProps<typeof DialogClosePart>) {
  return <DialogClosePart {...props} data-slot="dialog-close" />;
}

export function DialogTitle(props: ComponentProps<typeof DialogTitlePart>) {
  return <DialogTitlePart {...props} data-slot="dialog-title" />;
}

export function DialogDescription(props: ComponentProps<typeof DialogDescriptionPart>) {
  return <DialogDescriptionPart {...props} data-slot="dialog-description" />;
}

export function DialogHeader(props: ComponentProps<"div">) {
  return <div {...props} data-slot="dialog-header" />;
}

export function DialogFooter(props: ComponentProps<"div">) {
  return <div {...props} data-slot="dialog-footer" />;
}
