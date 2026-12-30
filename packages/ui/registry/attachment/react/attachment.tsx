import "../../core/vitehub.css";
import "../attachment.css";
import { X } from "lucide-react";
import type { ButtonHTMLAttributes, HTMLAttributes } from "react";
import type { NoEmits } from "../../core/contract.ts";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { AttachmentActionProps as AttachmentActionContract, AttachmentActionSlots, AttachmentMediaProps as AttachmentMediaContract, AttachmentMediaSlots, AttachmentProps as AttachmentContract, AttachmentSlots, AttachmentTriggerSlots } from "../types.ts";

type Part<Element> = ReactProps<NoEmits, NoEmits, AttachmentSlots> & Omit<HTMLAttributes<Element>, "children">;

export type AttachmentProps = ReactProps<AttachmentContract, NoEmits, AttachmentSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;
export type AttachmentActionProps = ReactProps<AttachmentActionContract, NoEmits, AttachmentActionSlots> & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "disabled">;
export type AttachmentActionsProps = Part<HTMLDivElement>;
export type AttachmentContentProps = Part<HTMLDivElement>;
export type AttachmentDescriptionProps = Part<HTMLSpanElement>;
export type AttachmentGroupProps = Part<HTMLDivElement>;
export type AttachmentMediaProps = ReactProps<AttachmentMediaContract, NoEmits, AttachmentMediaSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;
export type AttachmentTitleProps = Part<HTMLSpanElement>;
export type AttachmentTriggerProps = ReactProps<NoEmits, NoEmits, AttachmentTriggerSlots> & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children">;

export function Attachment({ status = "done", size = "md", orientation = "horizontal", ...rest }: AttachmentProps) {
  return <div {...rest} data-slot="attachment" data-status={status} data-size={size} data-orientation={orientation} />;
}

export function AttachmentAction({ label = "Remove", disabled = false, children, ...rest }: AttachmentActionProps) {
  return <button {...rest} type="button" data-slot="attachment-action" aria-label={label} disabled={disabled}>{children ?? <X aria-hidden="true" />}</button>;
}

export function AttachmentActions(props: AttachmentActionsProps) {
  return <div {...props} data-slot="attachment-actions" />;
}

export function AttachmentContent(props: AttachmentContentProps) {
  return <div {...props} data-slot="attachment-content" />;
}

export function AttachmentDescription(props: AttachmentDescriptionProps) {
  return <span {...props} data-slot="attachment-description" />;
}

export function AttachmentGroup(props: AttachmentGroupProps) {
  return <div data-slot="attachment-group" {...props} />;
}

export function AttachmentMedia({ kind = "icon", ...rest }: AttachmentMediaProps) {
  return <div {...rest} data-slot="attachment-media" data-kind={kind} />;
}

export function AttachmentTitle(props: AttachmentTitleProps) {
  return <span {...props} data-slot="attachment-title" />;
}

export function AttachmentTrigger({ render, children, ...rest }: AttachmentTriggerProps) {
  const part = { ...rest, "data-focus-inset": "", "data-slot": "attachment-trigger" };
  if (render !== undefined) return renderSlot(render, { props: part, children: () => children });
  return <button type="button" {...part}>{children}</button>;
}
