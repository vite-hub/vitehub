/*
 * Shared hit testing, drag gestures, pin placement and margin layout for comment layers.
 * The host owns the DOM, draft and measurements.
 */
import type { AnchorPoint, AnchorPosition, CommentThread as CommentThreadModel, ResolvedAnchor } from "@vite-hub/comments/client";
import { uiErrorDiagnostics } from "../error-diagnostics.ts";
import { consumedPointerEvents, draftPositionKey, type createCommentsCore } from "./comments-core.ts";

export const pinShape = (kind: CommentThreadModel["anchor"]["kind"]) => (kind === "area" || kind === "image" ? "round" : "point");

const clickSlop = 6;
const pinSpacing = 32;
const minimumArea = 8;
export const marginMinWidth = 900;
const marginGap = 8;
const marginCardHeight = 72;
const marginOpenHeight = 420;

export type CommentBox = { left: number; top: number; width: number; height: number };

function containerOf(box: CommentBox): Element | undefined {
  const center = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  const under = document.elementsFromPoint(center.x, center.y).find((element) => !element.closest("[data-comments-ui]") && !element.localName.startsWith("vitehub-") && element !== document.documentElement);
  for (let element: Element | null = under ?? null; element && element !== document.documentElement; element = element.parentElement) {
    const rect = element.getBoundingClientRect();
    if (rect.left <= box.left + 1 && rect.top <= box.top + 1 && rect.right >= box.left + box.width - 1 && rect.bottom >= box.top + box.height - 1) return element;
  }
  return undefined;
}

export function createLayerGesture(startDraft: ReturnType<typeof createCommentsCore>["actions"]["startDraft"], update: (box: CommentBox | null) => void) {
  let down: { x: number; y: number; draw: boolean } | null = null;
  let drawing: CommentBox | null = null;
  const draw = (box: CommentBox | null) => {
    drawing = box;
    update(box);
  };
  const boxFrom = (start: { x: number; y: number }, event: PointerEvent): CommentBox => ({
    left: Math.min(start.x, event.clientX),
    top: Math.min(start.y, event.clientY),
    width: Math.abs(event.clientX - start.x),
    height: Math.abs(event.clientY - start.y),
  });
  const press = (event: PointerEvent) => {
    draw(null);
    down = consumedPointerEvents.has(event) || event.button !== 0 ? null : { x: event.clientX, y: event.clientY, draw: event.pointerType !== "touch" };
    if (down?.draw && event.target instanceof Element) event.target.setPointerCapture?.(event.pointerId);
  };
  const move = (event: PointerEvent) => {
    if (!down?.draw) return;
    if (!drawing && Math.hypot(event.clientX - down.x, event.clientY - down.y) <= clickSlop) return;
    draw(boxFrom(down, event));
  };
  const release = (event: PointerEvent) => {
    const start = down;
    const drawn = drawing;
    down = null;
    draw(null);
    if (!start) return;
    if (drawn) {
      const box = boxFrom(start, event);
      const element = box.width >= minimumArea && box.height >= minimumArea ? containerOf(box) : undefined;
      if (!element) return;
      event.preventDefault();
      try {
        startDraft(element, { area: box, point: { x: box.left, y: box.top } });
      } catch {
        // Unanchorable area target ignores the drag gesture.
      }
      return;
    }
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > clickSlop) return;
    event.preventDefault();
    try {
      startDraft({ x: event.clientX, y: event.clientY });
    } catch {
      // Unanchorable point target ignores the click gesture.
    }
  };

  return { press, move, release, cancel() { down = null; draw(null); } };
}

export const layerPointStyle = ({ x, y }: AnchorPoint) => ({ left: `${x}px`, top: `${y}px` });
export const layerPinAnchor = (layer: () => HTMLElement | null | undefined, { x, y }: AnchorPoint, id?: string) => ({
  attach: "pin" as const,
  get rect() {
    const selector = id ? `[data-thread-id="${CSS.escape(id)}"]` : "[data-draft]";
    return layer()?.querySelector(`[data-slot="comment-pin"]${selector}`)?.getBoundingClientRect()
      ?? { left: x, top: y, right: x, bottom: y };
  },
});
export function marginPositions(pinned: CommentThreadModel[], shown: ReadonlySet<string>, openId: string | null, spots: Map<string, ResolvedAnchor>, cardHeights: ReadonlyMap<string, number>, draftY?: number) {
  type Entry = { key: string; y: number; thread?: CommentThreadModel; active: boolean };
  const entries: Entry[] = pinned.flatMap((thread) => {
    const spot = shown.has(thread.id) ? spots.get(thread.id) : undefined;
    return spot ? [{ active: openId === thread.id, key: thread.id, thread, y: spot.y }] : [];
  });
  if (draftY !== undefined) entries.push({ active: true, key: draftPositionKey, y: draftY });
  entries.sort((a, b) => a.y - b.y);
  const height = (entry: Entry) => cardHeights.get(entry.key) ?? (entry.active ? marginOpenHeight : marginCardHeight);
  const tops: number[] = [];
  let below = -Infinity;
  for (const entry of entries) {
    const top = Math.max(entry.y - 16, below + marginGap);
    tops.push(top);
    below = top + height(entry);
  }
  const edge = window.innerHeight - marginGap * 2;
  entries.forEach((entry, index) => {
    if (!entry.active || tops[index]! + height(entry) <= edge) return;
    tops[index] = Math.max(marginGap * 2, edge - height(entry));
    for (let before = index - 1; before >= 0; before--) tops[before] = Math.min(tops[before]!, tops[before + 1]! - marginGap - height(entries[before]!));
    for (let after = index + 1; after < entries.length; after++) tops[after] = Math.max(tops[after]!, tops[after - 1]! + marginGap + height(entries[after - 1]!));
  });
  const at = new Map(entries.map((entry, index) => [entry.key, tops[index]!]));
  return { at, entries, tops };
}

export function layerSpots(drawn: CommentThreadModel[], positions: ReadonlyMap<string, AnchorPosition>) {
  const spots = new Map<string, ResolvedAnchor>();
  for (const thread of drawn) {
    const position = positions.get(thread.id);
    if (!position || position.detached || position.clipped || thread.anchor.kind === "page") continue;
    const taken = (y: number) => [...spots.values()].some((spot) => Math.abs(spot.x - position.x) < pinSpacing && Math.abs(spot.y - y) < pinSpacing);
    let y = position.y;
    while (taken(y)) y += pinSpacing;
    if (y !== position.y && y > window.innerHeight - pinSpacing) {
      y = position.y - pinSpacing;
      while (taken(y)) y -= pinSpacing;
    }
    spots.set(thread.id, { ...position, y });
  }
  return spots;
}

export type CommentPageIslandState = "none" | "count" | "compose" | "open";

export function pageIslandStatus({ opened, commentMode, occupied, draft, expanded, listed, mayComment, hidden, count }: {
  opened: boolean; commentMode: boolean; occupied: boolean; draft: boolean; expanded: boolean; listed: number; mayComment: boolean; hidden: boolean; count: number;
}): CommentPageIslandState {
  if (opened) return "open";
  if (commentMode) {
    if (occupied) return "none";
    return "compose";
  }
  if (draft) return "open";
  if (expanded && (listed > 0 || mayComment)) return "open";
  if (hidden) return "none";
  return count > 0 ? "count" : "none";
}

export function missingCommentLayerSubject() {
  return uiErrorDiagnostics.UI_R0002({ message: "CommentLayer needs a `subject`, or the `comments` state from useComments()." });
}
