import { getContext, setContext, tick } from "svelte";
import {
  createMessageScrollerCore,
  startsAtEnd,
  type MessageScrollBehavior,
  type MessageScrollerCore,
  type MessageScrollerHost,
  type MessageScrollerView,
  type MessageScrollPosition,
} from "../../../src/internal/message-scroller-core.ts";

export { calculatePrependScrollTop } from "../../../src/internal/message-scroller-core.ts";
export type { MessageScrollBehavior, MessageScrollPosition };

export interface MessageScrollerContext {
  readonly atEnd: boolean;
  readonly isScrollable: boolean;
  readonly viewport: HTMLElement | null;
  scrollToEnd: MessageScrollerCore["scrollToEnd"];
  scrollToMessage: MessageScrollerCore["scrollToMessage"];
}

class View implements MessageScrollerView {
  atEnd = $state(true);
  isScrollable = $state(false);
  viewport = $state.raw<HTMLElement | null>(null);
}

interface Scroller {
  core: MessageScrollerCore;
  view: View;
  observe: () => void;
}

const key = Symbol("ViteHubMessageScroller");

export function provideMessageScroller(options: Omit<MessageScrollerHost, "afterRender" | "view">): Scroller {
  const view = new View();
  view.atEnd = startsAtEnd(options);
  const scroller: Scroller = {
    core: createMessageScrollerCore({ ...options, afterRender: (action) => void tick().then(action), view }),
    observe: () => {},
    view,
  };
  setContext(key, scroller);
  return scroller;
}

export function useScroller(): Scroller {
  const scroller = getContext<Scroller | undefined>(key);
  if (!scroller) throw new Error("Message scroller primitives must be used inside MessageScroller.");
  return scroller;
}

export function useMessageScroller(): MessageScrollerContext {
  const { core, view } = useScroller();
  return {
    get atEnd() {
      return view.atEnd;
    },
    get isScrollable() {
      return view.isScrollable;
    },
    get viewport() {
      return view.viewport;
    },
    scrollToEnd: core.scrollToEnd,
    scrollToMessage: core.scrollToMessage,
  };
}

export function chain<Event>(caller: unknown, own: (event: Event) => void): (event: Event) => void {
  return (event) => {
    if (typeof caller === "function") caller(event);
    own(event);
  };
}

export function noAnchor(style: string | null | undefined): string {
  return `overflow-anchor: none;${style ? ` ${style}` : ""}`;
}
