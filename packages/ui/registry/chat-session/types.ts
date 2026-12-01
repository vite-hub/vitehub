import type { ChatStatus, UIMessage } from "ai";
import type { ChatSlots } from "../chat/types.ts";

export interface ChatSessionValue {
  id: string;
  title?: string;
  messages: readonly UIMessage[];
}

export interface ChatSessionProps {
  session: ChatSessionValue;
  status?: ChatStatus;
}

export interface ChatSessionSlots extends Omit<ChatSlots, "header" | "footer"> {
  header?: (props: { session: ChatSessionValue }) => unknown;
  footer?: (props: { session: ChatSessionValue }) => unknown;
}
