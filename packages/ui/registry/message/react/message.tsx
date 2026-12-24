import "../../core/vitehub.css";
import "../message.css";
import type { HTMLAttributes } from "react";
import type { NoEmits } from "../../core/contract.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { MessageProps as MessageContract, MessageSlots } from "../types.ts";

type Part = ReactProps<NoEmits, NoEmits, MessageSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;

export type MessageProps = ReactProps<MessageContract, NoEmits, MessageSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;
export type MessageAvatarProps = Part;
export type MessageContentProps = Part;
export type MessageFooterProps = Part;
export type MessageGroupProps = Part;
export type MessageHeaderProps = Part;

export function Message({ align = "start", ...rest }: MessageProps) {
  return <div {...rest} data-slot="message" data-align={align} />;
}

export function MessageAvatar(props: MessageAvatarProps) {
  return <div {...props} data-slot="message-avatar" />;
}

export function MessageContent(props: MessageContentProps) {
  return <div {...props} data-slot="message-content" />;
}

export function MessageFooter(props: MessageFooterProps) {
  return <div {...props} data-slot="message-footer" />;
}

export function MessageGroup(props: MessageGroupProps) {
  return <div {...props} data-slot="message-group" />;
}

export function MessageHeader(props: MessageHeaderProps) {
  return <div {...props} data-slot="message-header" />;
}
