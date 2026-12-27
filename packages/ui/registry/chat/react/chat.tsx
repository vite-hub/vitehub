"use client";

import "../../core/vitehub.css";
import "../chat.css";
import type { UIMessage } from "ai";
import { ChevronDown } from "lucide-react";
import { Component, memo, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { HTMLAttributes, ReactNode } from "react";
import { mergeProps } from "@ui-sdk/react/primitive";
import type { NoEmits } from "../../core/contract.ts";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { ChatMessage } from "../../chat-message/react/index.ts";
import { chatActivity } from "../activity.ts";
import type {
  ChatProps as ChatContract,
  ChatSlots,
  MessageScrollerButtonProps as ButtonContract,
  MessageScrollerButtonSlots,
  MessageScrollerContentProps as ContentContract,
  MessageScrollerItemProps as ItemContract,
  MessageScrollerPartSlots,
  MessageScrollerProps as ScrollerContract,
  MessageScrollerSlots,
} from "../types.ts";
import { ScrollerContext, useInternalScroller, useScrollerState, useScrollerStore } from "./scroller.ts";

type Rest = Omit<HTMLAttributes<HTMLElement>, "children">;
type PartProps<Slots, Own = NoEmits> = ReactProps<Own, NoEmits, Slots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;

export type MessageScrollerProps = ReactProps<ScrollerContract, NoEmits, MessageScrollerSlots> & Rest;
export type MessageScrollerViewportProps = PartProps<MessageScrollerPartSlots>;
export type MessageScrollerContentProps = PartProps<MessageScrollerPartSlots, ContentContract>;
export type MessageScrollerItemProps = PartProps<MessageScrollerPartSlots, ItemContract>;
export type MessageScrollerButtonProps = ReactProps<ButtonContract, NoEmits, MessageScrollerButtonSlots> & Omit<HTMLAttributes<HTMLButtonElement>, "children">;

type Messages = Omit<ReactProps<NoEmits, NoEmits, Omit<ChatSlots, "default" | "message" | "status" | "scroll-button" | "scroll-button-icon" | "composer">>, "children">;
export type ChatProps = ReactProps<ChatContract, NoEmits, Omit<ChatSlots, "status">> & { activity?: ReactNode | ((scope: { label: string }) => ReactNode) } & Omit<HTMLAttributes<HTMLDivElement>, "children" | keyof ChatSlots>;

export function MessageScroller({ manualScroll = false, defaultScrollPosition = "end", edgeThreshold = 8, previousItemPeek = 64, render, children, ...rest }: MessageScrollerProps) {
  const store = useScrollerStore({ defaultScrollPosition, edgeThreshold, manualScroll, previousItemPeek });
  const { atEnd, isScrollable } = useScrollerState(store);
  const scope = { atEnd, isScrollable, scrollToEnd: store.core.scrollToEnd, scrollToMessage: store.core.scrollToMessage };
  const part = { ...rest, "data-slot": "message-scroller" };
  const body = () => renderSlot(children, scope);
  return (
    <ScrollerContext value={store}>
      {render !== undefined ? renderSlot(render, { props: part, children: body }) : <div {...part}>{body()}</div>}
    </ScrollerContext>
  );
}

export function MessageScrollerViewport({ render, children, ...rest }: MessageScrollerViewportProps) {
  const store = useInternalScroller();
  const viewport = useMemo(() => store.core.viewport(), [store]);
  const { atEnd } = useScrollerState(store);
  useLayoutEffect(() => viewport.connect(), [viewport]);
  useLayoutEffect(viewport.observe);
  const part = mergeProps({ "aria-label": "Messages", role: "region", tabIndex: 0 }, rest, {
    "data-at-end": atEnd ? "" : undefined,
    "data-slot": "message-scroller-viewport",
    onKeyDown: (event: { nativeEvent: KeyboardEvent }) => viewport.onKeydown(event.nativeEvent),
    onPointerDown: viewport.onPointerdown,
    onPointerUp: viewport.onPointerup,
    onScroll: viewport.onScroll,
    onWheel: (event: { nativeEvent: WheelEvent }) => viewport.onWheel(event.nativeEvent),
    ref: viewport.setElement,
    style: { overflowAnchor: "none", ...rest.style },
  });
  if (render !== undefined) return renderSlot(render, { props: part, children: () => children });
  return <div {...part}>{children}</div>;
}

class ContentSnapshot extends Component<{ children: ReactNode; measure: () => void; restore: () => void }> {
  override getSnapshotBeforeUpdate() {
    this.props.measure();
    return null;
  }

  override componentDidUpdate() {
    this.props.restore();
  }

  override render() {
    return this.props.children;
  }
}

export function MessageScrollerContent({ items = [], jumpOnPrepend = false, render, children, ...rest }: MessageScrollerContentProps) {
  const store = useInternalScroller();
  const latest = useRef({ items, jumpOnPrepend });
  const content = useMemo(() => store.core.content({ items: () => latest.current.items, jumpOnPrepend: () => latest.current.jumpOnPrepend }), [store]);
  const restore = () => {
    latest.current = { items, jumpOnPrepend };
    content.rendered();
  };
  useLayoutEffect(content.connect, [content]);
  const part = { "aria-relevant": "additions text" as const, role: "log", ...rest, "data-slot": "message-scroller-content", ref: content.setElement };
  const body = render !== undefined ? renderSlot(render, { props: part, children: () => children }) : <div {...part}>{children}</div>;
  return <ContentSnapshot measure={content.measure} restore={restore}>{body}</ContentSnapshot>;
}

export function MessageScrollerItem({ messageId, scrollAnchor = false, render, children, ...rest }: MessageScrollerItemProps) {
  const store = useInternalScroller();
  const latest = useRef({ messageId, scrollAnchor });
  const item = useMemo(() => store.core.item({ messageId: () => latest.current.messageId, scrollAnchor: () => latest.current.scrollAnchor }), [store]);
  useLayoutEffect(() => {
    latest.current = { messageId, scrollAnchor };
  });
  useLayoutEffect(() => {
    if (store.view.viewport) return item.connect();
    let disposed = false;
    let disconnect: (() => void) | undefined;
    queueMicrotask(() => {
      if (!disposed) disconnect = item.connect();
    });
    return () => {
      disposed = true;
      disconnect?.();
    };
  }, [item, store]);
  const part = mergeProps(rest, {
    "data-message-id": messageId,
    "data-slot": "message-scroller-item",
    ref: item.setElement,
    style: { overflowAnchor: "none", ...rest.style },
  });
  if (render !== undefined) return renderSlot(render, { props: part, children: () => children });
  return <div {...part}>{children}</div>;
}

export function MessageScrollerButton({ behavior = "smooth", render, children, ...rest }: MessageScrollerButtonProps) {
  const store = useInternalScroller();
  const latest = useRef(behavior);
  const button = useMemo(() => store.core.button({ behavior: () => latest.current }), [store]);
  useEffect(() => {
    latest.current = behavior;
  });
  useScrollerState(store);
  const active = button.active();
  const part = mergeProps({ "aria-label": "Scroll to latest message", onClick: button.press, type: "button" }, rest, {
    "data-active": active ? "true" : "false",
    "data-slot": "message-scroller-button",
    hidden: active ? rest.hidden : true,
    inert: active ? undefined : true,
    tabIndex: active ? rest.tabIndex : -1,
  });
  const body = () => (children === undefined ? "↓" : renderSlot(children, { scrollToEnd: store.core.scrollToEnd }));
  if (render !== undefined) return renderSlot(render, { props: part, children: body });
  return <button {...part}>{body()}</button>;
}

interface ChatRowProps {
  index: number;
  message: UIMessage;
  messageSlot: ChatProps["message"];
  scrollAnchor: boolean;
  streaming: boolean;
}

const ChatRow = memo(function ChatRow({ index, message, messageSlot, scrollAnchor, streaming, ...slots }: ChatRowProps & Messages) {
  return (
    <MessageScrollerItem messageId={message.id} scrollAnchor={scrollAnchor}>
      {messageSlot !== undefined ? renderSlot(messageSlot, { message, index }) : <ChatMessage message={message} streaming={streaming} {...slots} />}
    </MessageScrollerItem>
  );
});

export function Chat({
  messages = [],
  status = "ready",
  scrollButtonLabel = "Scroll to end",
  edgeThreshold = 8,
  previousItemPeek = 64,
  message: messageSlot,
  activity: statusRow,
  "scroll-button": scrollButton,
  "scroll-button-icon": scrollButtonIcon,
  composer,
  children,
  leading,
  header,
  actions,
  markdown,
  part,
  text,
  reasoning,
  tool,
  source,
  file,
  step,
  fallback,
  ...rest
}: ChatProps) {
  const busy = status === "streaming" || status === "submitted";
  const activity = chatActivity(messages, status);
  const ids = messages.map((message) => message.id);
  const slots: Messages = { leading, header, actions, markdown, part, text, reasoning, tool, source, file, step, fallback };
  return (
    <MessageScroller
      edgeThreshold={edgeThreshold}
      previousItemPeek={previousItemPeek}
      render={({ props }) => (
        <div {...props} {...rest} data-slot="chat">
          <MessageScrollerViewport>
            <MessageScrollerContent aria-busy={busy ? "true" : undefined} items={ids}>
              {messages.map((message, index) => {
                const last = index === messages.length - 1;
                return <ChatRow key={message.id} index={index} message={message} messageSlot={messageSlot} scrollAnchor={last && message.role === "user" && status !== "submitted"} streaming={last && busy} {...slots} />;
              })}
              {activity !== undefined && (statusRow !== undefined ? renderSlot(statusRow, { label: activity }) : (
                <p data-slot="chat-status" role="status">
                  <span aria-hidden="true" data-slot="chat-status-dot" />
                  <span data-slot="chat-status-label">{activity}</span>
                </p>
              ))}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton aria-label={scrollButtonLabel}>
            {scrollButtonIcon ?? <ChevronDown aria-hidden="true" />}
            {scrollButton ?? scrollButtonLabel}
          </MessageScrollerButton>
          {composer !== undefined && <div data-slot="chat-composer">{composer}</div>}
          {children}
        </div>
      )}
    />
  );
}
