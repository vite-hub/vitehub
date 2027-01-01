/**
 * The message scroller without a framework: it follows the end of a transcript, stops when the reader scrolls away,
 * jumps back on demand, anchors a new message, and keeps the reader's place when older messages are added on top.
 * `src/headless/message-scroller.ts` is its Vue binding, and a React or Svelte binding can use it the same way.
 *
 * The core keeps no observable state. It reads and writes one plain record, `host.view`, and each framework makes
 * that record observable in its own way. Options come in through getters, so the core always reads the newest props.
 *
 * Each part owns its own DOM state: `viewport()` the observers and the reader's input, `content()` the measures
 * around a render, `item()` one message element, `button()` the jump control. A `connect()` returns its cleanup and
 * can run again. The core renders nothing and reads the DOM only in `connect()`, in an event, or in a call that the
 * framework makes after it has rendered.
 */

export type MessageScrollBehavior = "auto" | "instant" | "smooth";
export type MessageScrollPosition = "start" | "end";

export interface MessageScrollerView {
  atEnd: boolean;
  isScrollable: boolean;
  viewport: HTMLElement | null;
}

export interface MessageScrollerHost {
  view: MessageScrollerView;
  defaultScrollPosition: () => MessageScrollPosition;
  edgeThreshold: () => number;
  manualScroll: () => boolean;
  previousItemPeek: () => number;
  /** Runs `action` once the framework has applied the changes that are pending now. */
  afterRender: (action: () => void) => void;
}

export interface MessageScrollerViewportCore {
  /** Starts to follow new content. Call it once the viewport element is set. */
  connect: () => () => void;
  /** Observes the viewport and content elements that are set now. Call it after each render. */
  observe: () => void;
  onKeydown: (event: KeyboardEvent) => void;
  onPointerdown: () => void;
  onPointerup: () => void;
  onScroll: () => void;
  onWheel: (event: WheelEvent) => void;
  setElement: (node: unknown) => void;
}

export interface MessageScrollerContentCore {
  /** Call it after the first render. */
  connect: () => void;
  /** Reads the scroll height and offset. Call it before the framework changes the DOM. */
  measure: () => void;
  /** Restores the reader's place after older messages were added. Call it after each later render. */
  rendered: () => void;
  setElement: (node: unknown) => void;
}

export interface MessageScrollerItemCore {
  /** Anchors the message when it asks for it. The cleanup forgets the element. */
  connect: () => () => void;
  setElement: (node: unknown) => void;
}

export interface MessageScrollerButtonCore {
  active: () => boolean;
  press: (event: Pick<MouseEvent, "currentTarget">) => void;
}

export interface MessageScrollerCore {
  refresh: () => void;
  scrollToEnd: (options?: { behavior?: MessageScrollBehavior }) => void;
  scrollToMessage: (id: string, options?: { behavior?: MessageScrollBehavior; block?: ScrollLogicalPosition }) => void;
  viewport: () => MessageScrollerViewportCore;
  content: (options: { items: () => readonly string[]; jumpOnPrepend: () => boolean }) => MessageScrollerContentCore;
  item: (options: { messageId: () => string; scrollAnchor: () => boolean }) => MessageScrollerItemCore;
  button: (options: { behavior: () => MessageScrollBehavior }) => MessageScrollerButtonCore;
}

function toNativeBehavior(value: MessageScrollBehavior | undefined): ScrollBehavior {
  const behavior = value ?? "smooth";
  return behavior === "instant" || (behavior === "smooth" && globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
    ? "auto"
    : behavior;
}

function elementOf(node: unknown): HTMLElement | null {
  return node instanceof HTMLElement ? node : null;
}

export function calculatePrependScrollTop(previousTop: number, previousHeight: number, nextHeight: number): number {
  return previousTop + (nextHeight - previousHeight);
}

/** Whether a scroller with these options starts at the end. It is the first value of `view.atEnd`. */
export function startsAtEnd(host: Pick<MessageScrollerHost, "defaultScrollPosition">): boolean {
  return host.defaultScrollPosition() === "end";
}

export function createMessageScrollerCore(host: MessageScrollerHost): MessageScrollerCore {
  const { view } = host;
  const items = new Map<string, HTMLElement>();
  let content: HTMLElement | null = null;
  let following = !host.manualScroll() && startsAtEnd(host);
  let lastTop = 0;
  let lastMax = 0;
  let syncBeforeMeasure: (() => void) | undefined;
  const recordPosition = (node: HTMLElement) => {
    lastTop = node.scrollTop;
    lastMax = node.scrollHeight - node.clientHeight;
  };

  let itemAnchored = false;
  let renderedIds: readonly string[] = [];
  let prependAnchor: { id: string; offset: number; scrollTop: number } | undefined;
  const offset = (item: HTMLElement, viewport: HTMLElement) => item.getBoundingClientRect().top - viewport.getBoundingClientRect().top;

  const visibleAnchor = (node: HTMLElement) => {
    const top = node.getBoundingClientRect().top;
    let low = 0;
    let high = renderedIds.length;
    let anchor: typeof prependAnchor;
    while (low < high) {
      const index = Math.floor((low + high) / 2);
      const id = renderedIds[index]!;
      const item = items.get(id);
      if (!item) return;
      const rect = item.getBoundingClientRect();
      if (rect.bottom <= top) low = index + 1;
      else {
        anchor = { id, offset: rect.top - top, scrollTop: node.scrollTop };
        high = index;
      }
    }
    return anchor;
  };

  const refresh = () => {
    const node = view.viewport;
    if (!node) return;
    if (node.scrollTop === lastTop) recordPosition(node);
    const distance = node.scrollHeight - node.clientHeight - node.scrollTop;
    view.atEnd = distance <= host.edgeThreshold();
    view.isScrollable = node.scrollHeight > node.clientHeight + 1;
  };
  const scrollToEnd: MessageScrollerCore["scrollToEnd"] = (scroll = {}) => {
    const node = view.viewport;
    if (!node) return;
    prependAnchor = undefined;
    following = true;
    node.scrollTo({ behavior: toNativeBehavior(scroll.behavior), top: node.scrollHeight });
    recordPosition(node);
    host.afterRender(refresh);
  };
  const scrollToMessage: MessageScrollerCore["scrollToMessage"] = (id, scroll = {}) => {
    const item = items.get(id);
    if (!item) return;
    following = scroll.block === "end";
    if (following) prependAnchor = undefined;
    item.scrollIntoView({ behavior: toNativeBehavior(scroll.behavior), block: scroll.block ?? "start" });
    if (view.viewport) recordPosition(view.viewport);
    if (prependAnchor && view.viewport) prependAnchor = visibleAnchor(view.viewport);
    host.afterRender(refresh);
  };

  return {
    refresh,
    scrollToEnd,
    scrollToMessage,
    viewport() {
      let resizeObserver: ResizeObserver | undefined;
      let mutationObserver: MutationObserver | undefined;
      let followFrame = 0;
      let pointerScrolling = false;
      const onScroll = () => {
        const scrolledByAnchor = prependAnchor !== undefined && view.viewport?.scrollTop === prependAnchor.scrollTop;
        if (view.viewport) reanchor(view.viewport);
        refresh();
        if (!view.viewport) return;
        const delta = view.viewport.scrollTop - lastTop;
        const previousMax = lastMax;
        recordPosition(view.viewport);
        const clamped = lastMax < previousMax && lastMax - lastTop < 1;
        if (view.atEnd && !scrolledByAnchor && (delta > 0 || (delta < 0 && clamped))) following = true;
        else if (pointerScrolling && delta < 0) following = false;
      };
      const syncPointer = () => {
        if (pointerScrolling && view.viewport && view.viewport.scrollTop !== lastTop) onScroll();
      };
      const endGesture = () => {
        syncPointer();
        pointerScrolling = false;
      };
      let observed: [HTMLElement | null, HTMLElement | null] = [null, null];
      const cancelFollow = () => {
        if (!followFrame) return;
        cancelAnimationFrame(followFrame);
        followFrame = 0;
      };
      const reanchor = (node: HTMLElement) => {
        if (!prependAnchor || node.scrollTop === prependAnchor.scrollTop) return;
        prependAnchor = visibleAnchor(node);
      };
      const follow = () => {
        syncPointer();
        const node = view.viewport;
        if (node) reanchor(node);
        if (prependAnchor && node) {
          const item = items.get(prependAnchor.id);
          if (!item || following) prependAnchor = undefined;
          else {
            const shift = offset(item, node) - prependAnchor.offset;
            if (Math.abs(shift) > 0.5) {
              node.scrollTop += shift;
              recordPosition(node);
            }
            prependAnchor.scrollTop = node.scrollTop;
          }
        }
        refresh();
        if (following) scrollToEnd({ behavior: "instant" });
      };
      const scheduleFollow = () => {
        if (followFrame) return;
        followFrame = requestAnimationFrame(() => {
          followFrame = 0;
          follow();
        });
      };
      const onResize = () => {
        if (prependAnchor) {
          cancelFollow();
          follow();
        } else scheduleFollow();
      };
      const observe = () => {
        const viewport = view.viewport;
        if (observed[0] === viewport && observed[1] === content) return;
        observed = [viewport, content];
        resizeObserver?.disconnect();
        mutationObserver?.disconnect();
        if (viewport) resizeObserver?.observe(viewport);
        if (content && content !== viewport) {
          resizeObserver?.observe(content);
          mutationObserver?.observe(content, { characterData: true, childList: true, subtree: true });
        }
      };
      return {
        connect() {
          if (!view.viewport) return () => {};
          resizeObserver = new ResizeObserver(onResize);
          mutationObserver = new MutationObserver(scheduleFollow);
          observed = [null, null];
          observe();
          follow();
          const node = view.viewport;
          recordPosition(node);
          syncBeforeMeasure = syncPointer;
          node.addEventListener("touchend", endGesture);
          node.addEventListener("touchcancel", endGesture);
          return () => {
            syncBeforeMeasure = undefined;
            node.removeEventListener("touchend", endGesture);
            node.removeEventListener("touchcancel", endGesture);
            pointerScrolling = false;
            cancelFollow();
            resizeObserver?.disconnect();
            mutationObserver?.disconnect();
            resizeObserver = undefined;
            mutationObserver = undefined;
          };
        },
        observe,
        onKeydown(event) {
          const movesBackward = ["ArrowUp", "Home", "PageUp"].includes(event.key) || (event.key === " " && event.shiftKey);
          const movesForward = ["ArrowDown", "End", "PageDown", " "].includes(event.key);
          if (movesBackward || (movesForward && !view.atEnd)) following = false;
        },
        onPointerdown() {
          pointerScrolling = true;
        },
        onPointerup: endGesture,
        onScroll,
        onWheel(event) {
          if (event.deltaY < 0 || !view.atEnd) following = false;
        },
        setElement(node) {
          view.viewport = elementOf(node);
        },
      };
    },
    content(options) {
      let previousFirst: string | undefined;
      let visible: typeof prependAnchor;
      let previousOffset: number | undefined;
      let previousHeight = 0;
      let previousTop = 0;
      return {
        connect() {
          renderedIds = options.items();
          previousFirst = renderedIds[0];
        },
        measure() {
          syncBeforeMeasure?.();
          itemAnchored = false;
          const viewport = view.viewport;
          visible = viewport && !following ? visibleAnchor(viewport) : undefined;
          const item = previousFirst && items.get(previousFirst);
          previousOffset = viewport && item ? offset(item, viewport) : undefined;
          previousHeight = viewport?.scrollHeight ?? 0;
          previousTop = viewport?.scrollTop ?? 0;
        },
        rendered() {
          const viewport = view.viewport;
          const ids = options.items();
          renderedIds = ids;
          const first = ids[0];
          if (!itemAnchored && !options.jumpOnPrepend() && viewport && previousFirst && first !== previousFirst && ids.includes(previousFirst) && !following) {
            const retained = visible && items.has(visible.id) ? visible : undefined;
            const id = retained?.id ?? previousFirst;
            const item = items.get(id);
            const before = retained?.offset ?? previousOffset;
            if (item && before !== undefined) viewport.scrollTop += offset(item, viewport) - before;
            else viewport.scrollTop = calculatePrependScrollTop(previousTop, previousHeight, viewport.scrollHeight);
            recordPosition(viewport);
            prependAnchor = item ? { id, offset: offset(item, viewport), scrollTop: viewport.scrollTop } : undefined;
          } else if (first !== previousFirst && !itemAnchored) prependAnchor = undefined;
          previousFirst = first;
          refresh();
        },
        setElement(node) {
          if (!node) prependAnchor = undefined;
          content = elementOf(node);
        },
      };
    },
    item(options) {
      let element: HTMLElement | null = null;
      return {
        connect() {
          if (element) items.set(options.messageId(), element);
          if (options.scrollAnchor() && element) {
            itemAnchored = true;
            following = false;
            const viewport = view.viewport;
            if (viewport) {
              viewport.scrollTop += offset(element, viewport) - host.previousItemPeek();
              recordPosition(viewport);
              prependAnchor = { id: options.messageId(), offset: offset(element, viewport), scrollTop: viewport.scrollTop };
            } else prependAnchor = undefined;
          }
          return () => {
            items.delete(options.messageId());
          };
        },
        setElement(node) {
          if (element) items.delete(options.messageId());
          element = elementOf(node);
          if (element) items.set(options.messageId(), element);
        },
      };
    },
    button(options) {
      const active = () => view.isScrollable && !view.atEnd;
      return {
        active,
        press(event) {
          if (!active()) return;
          if (document.activeElement === event.currentTarget) view.viewport?.focus({ preventScroll: true });
          scrollToEnd({ behavior: options.behavior() });
        },
      };
    },
  };
}
