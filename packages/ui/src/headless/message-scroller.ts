import {
  computed,
  inject,
  mergeProps,
  nextTick,
  onBeforeUnmount,
  onMounted,
  onUpdated,
  provide,
  proxyRefs,
  ref,
  type CSSProperties,
  type InjectionKey,
  type Ref,
} from "vue";
import { uiErrorDiagnostics } from "../error-diagnostics.ts";
import {
  createMessageScrollerCore,
  startsAtEnd,
  type MessageScrollBehavior,
  type MessageScrollerCore,
  type MessageScrollPosition,
} from "../internal/message-scroller-core.ts";

export { calculatePrependScrollTop } from "../internal/message-scroller-core.ts";
export type { MessageScrollBehavior, MessageScrollPosition };

export interface MessageScrollerContext {
  atEnd: Readonly<Ref<boolean>>;
  isScrollable: Readonly<Ref<boolean>>;
  scrollToEnd: (options?: { behavior?: MessageScrollBehavior }) => void;
  scrollToMessage: (
    id: string,
    options?: { behavior?: MessageScrollBehavior; block?: ScrollLogicalPosition },
  ) => void;
  viewport: Ref<HTMLElement | null>;
}

interface InternalMessageScrollerContext extends MessageScrollerContext {
  core: MessageScrollerCore;
}

export interface MessageScrollerOptions {
  defaultScrollPosition: () => MessageScrollPosition;
  edgeThreshold: () => number;
  manualScroll: () => boolean;
  previousItemPeek: () => number;
}

export interface MessageScrollerContentOptions {
  items: () => readonly string[];
  jumpOnPrepend: () => boolean;
}

export interface MessageScrollerItemOptions {
  messageId: () => string;
  scrollAnchor: () => boolean;
}

const messageScrollerKey: InjectionKey<InternalMessageScrollerContext> = Symbol("ViteHubMessageScroller");

function useInternalMessageScroller(): InternalMessageScrollerContext {
  const context = inject(messageScrollerKey);
  if (!context) throw uiErrorDiagnostics.UI_R0002({ message: "Message scroller primitives must be used inside MessageScroller." });
  return context;
}

export function useMessageScroller(): MessageScrollerContext {
  return useInternalMessageScroller();
}

export function provideMessageScroller(options: MessageScrollerOptions): MessageScrollerContext {
  const viewport = ref<HTMLElement | null>(null);
  const atEnd = ref(startsAtEnd(options));
  const isScrollable = ref(false);
  const core = createMessageScrollerCore({ ...options, afterRender: nextTick, view: proxyRefs({ atEnd, isScrollable, viewport }) });
  const context: InternalMessageScrollerContext = {
    atEnd,
    core,
    isScrollable,
    scrollToEnd: core.scrollToEnd,
    scrollToMessage: core.scrollToMessage,
    viewport,
  };
  provide(messageScrollerKey, context);
  return context;
}

export function useMessageScrollerViewport(): (attrs: Record<string, unknown>) => Record<string, unknown> {
  const context = useInternalMessageScroller();
  const viewport = context.core.viewport();
  let disconnect: (() => void) | undefined;
  onMounted(() => {
    disconnect = viewport.connect();
  });
  onUpdated(viewport.observe);
  onBeforeUnmount(() => {
    disconnect?.();
    context.viewport.value = null;
  });
  return ({ style, ...attrs }) => mergeProps({ "aria-label": "Messages", role: "region", tabindex: 0 }, attrs, {
    "data-at-end": context.atEnd.value ? "" : undefined,
    "data-slot": "message-scroller-viewport",
    onKeydown: viewport.onKeydown,
    onPointerdown: viewport.onPointerdown,
    onPointerup: viewport.onPointerup,
    onScroll: viewport.onScroll,
    onWheel: viewport.onWheel,
    ref: viewport.setElement,
    style: [{ overflowAnchor: "none" } satisfies CSSProperties, style],
  });
}

export function useMessageScrollerContent(options: MessageScrollerContentOptions): (attrs: Record<string, unknown>) => Record<string, unknown> {
  const content = useInternalMessageScroller().core.content(options);
  onMounted(content.connect);
  onUpdated(content.rendered);
  return (attrs) => {
    content.measure();
    return { "aria-relevant": "additions text", role: "log", ...attrs, "data-slot": "message-scroller-content", ref: content.setElement };
  };
}

export function useMessageScrollerItem(options: MessageScrollerItemOptions): (attrs: Record<string, unknown>) => Record<string, unknown> {
  const item = useInternalMessageScroller().core.item(options);
  let disconnect: (() => void) | undefined;
  onMounted(() => {
    disconnect = item.connect();
  });
  onBeforeUnmount(() => disconnect?.());
  return (attrs) => ({
    ...attrs,
    "data-message-id": options.messageId(),
    "data-slot": "message-scroller-item",
    ref: item.setElement,
    style: [{ overflowAnchor: "none" } satisfies CSSProperties, attrs.style],
  });
}

export function useMessageScrollerButton(behavior: () => MessageScrollBehavior): {
  active: Readonly<Ref<boolean>>;
  part: (attrs: Record<string, unknown>) => Record<string, unknown>;
  scrollToEnd: MessageScrollerContext["scrollToEnd"];
} {
  const context = useInternalMessageScroller();
  const button = context.core.button({ behavior });
  const active = computed(button.active);
  const part = (attrs: Record<string, unknown>) => mergeProps({
    "aria-label": "Scroll to latest message",
    onClick: button.press,
    type: "button",
  }, attrs, {
    "data-active": active.value ? "true" : "false",
    "data-slot": "message-scroller-button",
    hidden: active.value ? attrs.hidden : true,
    inert: active.value ? undefined : true,
    tabindex: active.value ? attrs.tabindex : -1,
  });
  return { active, part, scrollToEnd: context.scrollToEnd };
}
