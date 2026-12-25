import { createContext, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  createMessageScrollerCore,
  startsAtEnd,
  type MessageScrollBehavior,
  type MessageScrollerCore,
  type MessageScrollerView,
  type MessageScrollPosition,
} from "../../../src/internal/message-scroller-core.ts";

export { calculatePrependScrollTop } from "../../../src/internal/message-scroller-core.ts";
export type { MessageScrollBehavior, MessageScrollPosition };

export interface MessageScrollerContext {
  atEnd: boolean;
  isScrollable: boolean;
  scrollToEnd: MessageScrollerCore["scrollToEnd"];
  scrollToMessage: MessageScrollerCore["scrollToMessage"];
  viewport: { readonly current: HTMLElement | null };
}

export interface MessageScrollerOptions {
  defaultScrollPosition: MessageScrollPosition;
  edgeThreshold: number;
  manualScroll: boolean;
  previousItemPeek: number;
}

interface Store {
  core: MessageScrollerCore;
  view: MessageScrollerView;
  subscribe: (listener: () => void) => () => void;
  snapshot: () => { atEnd: boolean; isScrollable: boolean };
}

export const ScrollerContext = createContext<Store | undefined>(undefined);

function createStore(options: { current: MessageScrollerOptions }): Store {
  let snapshot = { atEnd: startsAtEnd({ defaultScrollPosition: () => options.current.defaultScrollPosition }), isScrollable: false };
  const listeners = new Set<() => void>();
  const write = (next: Partial<typeof snapshot>) => {
    const merged = { ...snapshot, ...next };
    if (merged.atEnd === snapshot.atEnd && merged.isScrollable === snapshot.isScrollable) return;
    snapshot = merged;
    for (const listener of listeners) listener();
  };
  const view: MessageScrollerView = {
    viewport: null,
    get atEnd() {
      return snapshot.atEnd;
    },
    set atEnd(atEnd) {
      write({ atEnd });
    },
    get isScrollable() {
      return snapshot.isScrollable;
    },
    set isScrollable(isScrollable) {
      write({ isScrollable });
    },
  };
  const core = createMessageScrollerCore({
    afterRender: (action) => queueMicrotask(action),
    defaultScrollPosition: () => options.current.defaultScrollPosition,
    edgeThreshold: () => options.current.edgeThreshold,
    manualScroll: () => options.current.manualScroll,
    previousItemPeek: () => options.current.previousItemPeek,
    view,
  });
  return {
    core,
    view,
    snapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function useScrollerStore(options: MessageScrollerOptions): Store {
  const latest = useRef(options);
  const [store] = useState(() => createStore(latest));
  useLayoutEffect(() => {
    const changed = latest.current.edgeThreshold !== options.edgeThreshold;
    latest.current = options;
    if (changed) store.core.refresh();
  });
  return store;
}

export function useScrollerState(store: Store): { atEnd: boolean; isScrollable: boolean } {
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
}

export function useInternalScroller(): Store {
  const store = useContext(ScrollerContext);
  if (!store) throw new Error("Message scroller primitives must be used inside MessageScroller.");
  return store;
}

export function useMessageScroller(): MessageScrollerContext {
  const store = useInternalScroller();
  const { atEnd, isScrollable } = useScrollerState(store);
  return {
    atEnd,
    isScrollable,
    scrollToEnd: store.core.scrollToEnd,
    scrollToMessage: store.core.scrollToMessage,
    viewport: { get current() { return store.view.viewport; } },
  };
}
