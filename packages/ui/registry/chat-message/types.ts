import type { UIMessage } from "ai";
import type { MessagePartsSlots } from "../message-parts/types.ts";

export interface ChatMessageProps {
  message: UIMessage;
  streaming?: boolean;
}

export interface ChatMessageSlots extends MessagePartsSlots {
  default?: (props: { message: UIMessage }) => unknown;
  leading?: (props: { message: UIMessage }) => unknown;
  header?: (props: { message: UIMessage }) => unknown;
  actions?: (props: { message: UIMessage }) => unknown;
}
