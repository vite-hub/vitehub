"use client";

import "../../core/vitehub.css";
import "../toast.css";
import { Toast, ToastAction, ToastClose, ToastDescription, ToastRegion, ToastTitle } from "@ui-sdk/react/toast";
import { X } from "lucide-react";
import type { NoEmits } from "../../core/contract.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { ToasterProps as ToasterContract, ToasterSlots } from "../types.ts";

export type ToasterProps = ReactProps<ToasterContract, NoEmits, ToasterSlots>;

export function Toaster({ toaster, side = "bottom", closeLabel = "Dismiss", children }: ToasterProps) {
  return (
    <ToastRegion data-slot="toast-region" toaster={toaster} side={side}>
      {() => children ?? (
        <Toast data-slot="toast">
          <div data-slot="toast-content">
            <ToastTitle data-slot="toast-title" />
            <ToastDescription data-slot="toast-description" />
          </div>
          <ToastAction data-slot="toast-action" />
          <ToastClose data-slot="toast-close" aria-label={closeLabel}><X aria-hidden="true" /></ToastClose>
        </Toast>
      )}
    </ToastRegion>
  );
}
