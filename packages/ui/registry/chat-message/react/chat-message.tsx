import "../../core/vitehub.css";
import "../chat-message.css";
import type { UIMessage } from "ai";
import type { HTMLAttributes } from "react";
import { Bubble, BubbleContent } from "../../bubble/react/index.ts";
import type { NoEmits } from "../../core/contract.ts";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { Message, MessageAvatar, MessageContent, MessageFooter, MessageHeader } from "../../message/react/index.ts";
import { MessageParts } from "../../message-parts/react/index.ts";
import type { ChatMessageProps as ChatMessageContract, ChatMessageSlots } from "../types.ts";

export type ChatMessageProps = ReactProps<ChatMessageContract, NoEmits, ChatMessageSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children" | keyof ChatMessageSlots>;

const roles: Record<UIMessage["role"], string> = { assistant: "Assistant", system: "System", user: "User" };

export function ChatMessage({ message, streaming = false, children, leading, header, actions, markdown, part, text, reasoning, tool, source, file, step, fallback, ...rest }: ChatMessageProps) {
  const user = message.role === "user";
  const scope = { message };
  const parts = <MessageParts parts={message.parts} streaming={streaming} markdown={markdown} part={part} text={text} reasoning={reasoning} tool={tool} source={source} file={file} step={step} fallback={fallback} />;
  return (
    <div {...rest} id={message.id} data-slot="chat-message" data-role={message.role} aria-label={typeof rest["aria-label"] === "string" ? rest["aria-label"] : `${roles[message.role] ?? "System"} message`}>
      <Message align={user ? "end" : "start"}>
        {leading !== undefined && <MessageAvatar>{renderSlot(leading, scope)}</MessageAvatar>}
        <MessageContent>
          {header !== undefined && <MessageHeader>{renderSlot(header, scope)}</MessageHeader>}
          {children !== undefined ? renderSlot(children, scope) : user ? <Bubble align="end" variant="soft"><BubbleContent>{parts}</BubbleContent></Bubble> : parts}
          {actions !== undefined && <MessageFooter>{renderSlot(actions, scope)}</MessageFooter>}
        </MessageContent>
      </Message>
    </div>
  );
}
