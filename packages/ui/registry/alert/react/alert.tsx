import "../../core/vitehub.css";
import "../alert.css";
import { X } from "lucide-react";
import type { ButtonHTMLAttributes, HTMLAttributes } from "react";
import type { NoEmits } from "../../core/contract.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { AlertActionsSlots, AlertCloseEmits, AlertCloseProps as AlertCloseContract, AlertCloseSlots, AlertContentSlots, AlertDescriptionSlots, AlertProps as AlertContract, AlertSlots, AlertTitleSlots } from "../types.ts";

export type AlertProps = ReactProps<AlertContract, NoEmits, AlertSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;
export type AlertContentProps = ReactProps<NoEmits, NoEmits, AlertContentSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;
export type AlertTitleProps = ReactProps<NoEmits, NoEmits, AlertTitleSlots> & Omit<HTMLAttributes<HTMLParagraphElement>, "children">;
export type AlertDescriptionProps = ReactProps<NoEmits, NoEmits, AlertDescriptionSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;
export type AlertActionsProps = ReactProps<NoEmits, NoEmits, AlertActionsSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;
export type AlertCloseProps = ReactProps<AlertCloseContract, AlertCloseEmits, AlertCloseSlots> & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "onClose">;

export function Alert({ tone = "neutral", variant = "soft", icon, children, ...rest }: AlertProps) {
  return (
    <div {...rest} data-slot="alert" data-tone={tone} data-variant={variant} role={tone === "error" || tone === "warning" ? "alert" : "status"}>
      {icon}
      {children}
    </div>
  );
}

export function AlertContent(props: AlertContentProps) {
  return <div {...props} data-slot="alert-content" />;
}

export function AlertTitle(props: AlertTitleProps) {
  return <p {...props} data-slot="alert-title" />;
}

export function AlertDescription(props: AlertDescriptionProps) {
  return <div {...props} data-slot="alert-description" />;
}

export function AlertActions(props: AlertActionsProps) {
  return <div {...props} data-slot="alert-actions" />;
}

export function AlertClose({ label = "Dismiss", onClose, onClick, children, ...rest }: AlertCloseProps) {
  return (
    <button
      {...rest}
      type="button"
      data-slot="alert-close"
      aria-label={label}
      onClick={(event) => {
        onClick?.(event);
        onClose?.();
      }}
    >
      {children ?? <X aria-hidden="true" />}
    </button>
  );
}
