import { createMotionList, type MotionList } from "../motion/list.ts";
import { travel } from "../motion/helpers/travel.ts";

/** A picture in a comment box: the key that `remove` gives back, its file name, and its preview URL. */
export interface CommentStackImage {
  key: string;
  name: string;
  url: string;
}

export interface ImageStackBounds {
  left: number;
  width: number;
  offset: number;
  scrollable: boolean;
  below: boolean;
}

/** The record that the stack writes. The framework observes it. */
export interface ImageStackView {
  fanned: boolean;
  bounds: ImageStackBounds;
}

export interface ImageStackHost {
  root: () => HTMLElement | null | undefined;
  cards: () => HTMLElement | null | undefined;
  count: () => number;
  /** Where a new picture comes from, such as the text for a paste. */
  origin: () => Element | null | undefined;
  /** A picture is open full size. */
  zoomed: () => boolean;
}

const closeDelay = 250;

export const stackBounds = (): ImageStackBounds => ({ left: 0, width: 0, offset: 0, scrollable: false, below: false });

export const pictureLabel = (count: number) => (count === 1 ? "1 picture" : `${count} pictures`);

/** The custom properties that place the fan, as the stack writes them in `style`. */
export const stackVariables = ({ bounds }: ImageStackView, count: number): Record<string, string> => ({
  "--vh-fan-offset": `${bounds.offset}px`,
  "--vh-fan-left": `${bounds.left}px`,
  "--vh-fan-room": `${bounds.width}px`,
  "--vh-fan-count": String(count),
});

/**
 * The pictures of a comment box as one stack of cards beside the text, with their count. Hover or focus fans them out
 * above the box or below it if there is more room there. A new picture comes out of `origin` and the others move to make
 * room (docs/design/motion.md, "Items are added, removed, or reordered"). The fan travels each card from its place in the
 * stack to its place in the fan and back, and stays open while a picture is open. The framework draws the cards and calls
 * `beforeUpdate` and `updated` around each draw. `connect` returns its cleanup and can run again.
 */
export function createImageStack(view: ImageStackView, host: ImageStackHost) {
  let observer: ResizeObserver | undefined;
  let list: MotionList | undefined;
  let closer: ReturnType<typeof setTimeout> | undefined;
  let hovered = false;
  let focused = false;
  let refocus = false;
  let fanFrom: Map<HTMLElement, DOMRect> | undefined;

  const cardElements = () => [...(host.cards()?.children ?? [])].filter((child): child is HTMLElement => child instanceof HTMLElement && child.hasAttribute("data-key") && !child.hasAttribute("data-motion-ghost"));

  function measureBounds() {
    const stack = host.root();
    if (!stack) return;
    const box = stack.closest("[data-slot=comment-composer]") ?? stack;
    const rect = box.getBoundingClientRect();
    const left = Math.max(0, rect.left);
    const documentRoot = stack.ownerDocument.documentElement;
    const width = Math.max(0, Math.min(documentRoot.clientWidth, rect.right) - left);
    const stackRect = stack.getBoundingClientRect();
    const x = left - stackRect.left;
    const rem = Number.parseFloat(getComputedStyle(documentRoot).fontSize) || 16;
    const scrollable = width < (host.count() * 4 + 0.5) * rem;
    const below = rect.top < 4.5 * rem && documentRoot.clientHeight - rect.bottom > rect.top;
    const offset = below ? rect.bottom - stackRect.bottom : stackRect.top - rect.top;
    const previous = view.bounds;
    if (previous.left !== x || previous.width !== width || previous.offset !== offset || previous.scrollable !== scrollable || previous.below !== below) {
      view.bounds = { left: x, width, offset, scrollable, below };
    }
  }

  function setFanned(value: boolean) {
    clearTimeout(closer);
    if (value && host.count() === 0) value = false;
    if (view.fanned === value) return;
    fanFrom = new Map(cardElements().map((card) => [card, card.getBoundingClientRect()]));
    if (value) measureBounds();
    view.fanned = value;
  }

  const closeSoon = () => {
    clearTimeout(closer);
    closer = setTimeout(() => {
      if (!focused && !hovered && !host.zoomed()) setFanned(false);
    }, closeDelay);
  };

  function connect() {
    const cards = host.cards();
    if (cards) list = createMotionList(cards);
    const box = host.root()?.closest("[data-slot=comment-composer]");
    if (box && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        if (view.fanned) measureBounds();
      });
      observer.observe(box);
    }
    return () => {
      clearTimeout(closer);
      observer?.disconnect();
      observer = undefined;
      list?.destroy();
      list = undefined;
    };
  }

  function beforeUpdate() {
    if (!fanFrom) list?.measure();
  }

  function updated() {
    if (host.count() === 0 && view.fanned) setFanned(false);
    if (view.fanned) measureBounds();
    const from = fanFrom;
    fanFrom = undefined;
    if (!from) return list?.play({ origin: host.origin() ?? undefined });
    for (const [card, box] of from) if (card.isConnected) void travel(card, { from: box });
  }

  const on = {
    focusin(event: FocusEvent) {
      focused = true;
      if (refocus) return;
      if (event.target instanceof Element && event.target.matches(":focus-visible")) setFanned(true);
    },
    focusout(event: FocusEvent) {
      if (event.relatedTarget instanceof Node && host.root()?.contains(event.relatedTarget)) return;
      focused = false;
      closeSoon();
    },
    keydown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || !view.fanned) return;
      event.preventDefault();
      event.stopPropagation();
      setFanned(false);
      refocus = true;
      host.root()?.querySelector<HTMLElement>("[data-slot=comment-image-stack-toggle]")?.focus();
      refocus = false;
    },
    pointerenter(event: PointerEvent) {
      if (event.pointerType !== "mouse") return;
      hovered = true;
      setFanned(true);
    },
    pointerleave(event: PointerEvent) {
      if (event.pointerType !== "mouse") return;
      hovered = false;
      closeSoon();
    },
    toggle: () => setFanned(hovered || !view.fanned),
  };

  return { beforeUpdate, connect, on, updated };
}

export type ImageStack = ReturnType<typeof createImageStack>;
