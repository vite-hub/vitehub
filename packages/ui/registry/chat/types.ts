import type { ChatStatus, UIMessage } from "ai";
import type { ChatMessageSlots } from "../chat-message/types.ts";
import type { MessageScrollBehavior, MessageScrollPosition } from "../../src/internal/message-scroller-core.ts";

export type { MessageScrollBehavior, MessageScrollPosition };

export interface ChatProps {
  messages?: readonly UIMessage[];
  status?: ChatStatus;
  scrollButtonLabel?: string;
  edgeThreshold?: number;
  previousItemPeek?: number;
}

export interface ChatSlots extends Omit<ChatMessageSlots, "default"> {
  default?: () => unknown;
  message?: (props: { message: UIMessage; index: number }) => unknown;
  status?: (props: { label: string }) => unknown;
  "scroll-button"?: () => unknown;
  "scroll-button-icon"?: () => unknown;
  composer?: () => unknown;
}

export interface MessageScrollerProps {
  manualScroll?: boolean;
  defaultScrollPosition?: MessageScrollPosition;
  edgeThreshold?: number;
  previousItemPeek?: number;
}

export interface MessageScrollerScope {
  atEnd: boolean;
  isScrollable: boolean;
  scrollToEnd: (options?: { behavior?: MessageScrollBehavior }) => void;
  scrollToMessage: (id: string, options?: { behavior?: MessageScrollBehavior; block?: ScrollLogicalPosition }) => void;
}

export interface MessageScrollerSlots {
  default?: (props: MessageScrollerScope) => unknown;
  render?: (scope: { props: Record<string, unknown>; children: () => unknown }) => unknown;
}

export interface MessageScrollerPartSlots {
  default?: () => unknown;
  render?: (scope: { props: Record<string, unknown>; children: () => unknown }) => unknown;
}

export interface MessageScrollerContentProps {
  items?: readonly string[];
  jumpOnPrepend?: boolean;
}

export interface MessageScrollerItemProps {
  messageId: string;
  scrollAnchor?: boolean;
}

export interface MessageScrollerButtonProps {
  behavior?: MessageScrollBehavior;
}

export interface MessageScrollerButtonSlots {
  default?: (props: { scrollToEnd: MessageScrollerScope["scrollToEnd"] }) => unknown;
  render?: (scope: { props: Record<string, unknown>; children: () => unknown }) => unknown;
}
