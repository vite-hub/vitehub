"use client";

import "../../core/vitehub.css";
import "../chat-session.css";
import type { HTMLAttributes } from "react";
import type { NoEmits } from "../../core/contract.ts";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { Chat } from "../../chat/react/index.ts";
import type { ChatProps } from "../../chat/react/index.ts";
import type { ChatSessionProps as ChatSessionContract, ChatSessionSlots } from "../types.ts";

export type ChatSessionProps = ReactProps<ChatSessionContract, NoEmits, Omit<ChatSessionSlots, "status">> & { activity?: ChatProps["activity"] } & Omit<HTMLAttributes<HTMLElement>, "children" | keyof ChatSessionSlots>;

export function ChatSession({ session, status = "ready", header, footer, activity, message, "scroll-button": scrollButton, "scroll-button-icon": scrollButtonIcon, composer, children, leading, actions, markdown, part, text, reasoning, tool, source, file, step, fallback, ...rest }: ChatSessionProps) {
  const scope = { session };
  return (
    <section {...rest} data-slot="chat-session" aria-label={typeof rest["aria-label"] === "string" ? rest["aria-label"] : session.title ?? "Agent session"} data-session-id={session.id}>
      {header !== undefined ? renderSlot(header, scope) : session.title ? (
        <header data-slot="chat-session-header">
          <h2 data-slot="chat-session-title">{session.title}</h2>
        </header>
      ) : null}
      <Chat messages={session.messages} status={status} message={message} activity={activity} scroll-button={scrollButton} scroll-button-icon={scrollButtonIcon} composer={composer} leading={leading} actions={actions} markdown={markdown} part={part} text={text} reasoning={reasoning} tool={tool} source={source} file={file} step={step} fallback={fallback}>
        {children}
      </Chat>
      {footer !== undefined && renderSlot(footer, scope)}
    </section>
  );
}
