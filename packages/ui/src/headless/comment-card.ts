/**
 * Comment cards use viewport coordinates. Hosts supply the anchor and preferred card size.
 * The nearest corner is chosen only after the card fits inside the viewport margins.
 */
import { find } from "linkifyjs";

export interface CommentCardAnchor {
  rect: { left: number; top: number; right: number; bottom: number };
  attach: "pin" | "text";
  rail?: { left: number; width: number };
}

export type CommentCardCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right" | "none";
export type CommentCardInset = Partial<Record<"top" | "right" | "bottom" | "left", number>>;
export type CommentCardKind = "composer" | "thread";

export interface PlaceholderContext {
  pin?: boolean;
  files?: number;
  suggesting?: boolean;
  quote?: boolean;
  area?: boolean;
}

export function commentPlaceholder(context: PlaceholderContext) {
  if (context.files || context.suggesting) return "Add a note (optional)";
  if (context.pin) return "Comment, ↵ to send";
  if (context.quote) return "Add a comment";
  return context.area ? "Comment on this area" : "Comment on this spot";
}

/** Text that can send immediately. A standalone frame can pass its own Linkify function. */
export function commentPasteBody(data: DataTransfer, findUrls = find) {
  const text = data.getData("text/plain");
  if (data.files.length || !text.trim() || data.getData("text/uri-list")) return;
  if (/<(?:a\s[^>]*\bhref\s*=|img\b)/i.test(data.getData("text/html"))) return;
  if (/\b(?:[a-z][a-z\d+.-]*:\/\/|www\.|mailto:|tel:|sms:)\S/i.test(text)) return;
  if (/\[[^\]\n]*\]\s*(?:\([^\n)]*\)|\[[^\]\n]*\])|<[^<>\s@]+@[^<>\s@]+>/u.test(text)) return;
  const explicitPathPrefix = /(?:^|[\s("'\x60[{<])\.{1,2}\/[^\s"'\x60()[\]{}<>,;]*$/u;
  if (findUrls(text, "url").some(({ start }) => !explicitPathPrefix.test(text.slice(0, start)))) return;
  return text;
}

/** Replace the selection as the textarea would, respecting its limit without splitting a surrogate pair. */
export function commentPasteText(field: HTMLTextAreaElement, pasted: string) {
  const prefix = field.value.slice(0, field.selectionStart);
  const suffix = field.value.slice(field.selectionEnd);
  let inserted = pasted.replace(/\r\n?/g, "\n");
  if (field.maxLength >= 0) {
    let room = Math.max(0, field.maxLength - prefix.length - suffix.length);
    if (room > 0 && (inserted.codePointAt(room - 1) ?? 0) > 0xffff) room--;
    inserted = inserted.slice(0, room);
  }
  return inserted ? prefix + inserted + suffix : field.value;
}

export { commentImageCover } from "../internal/image-zoom-core.ts";

export function placeCommentCard({ kind, anchor, size, viewport, inset = {} }: {
  kind: CommentCardKind;
  anchor: CommentCardAnchor;
  size: { width: number; height: number };
  viewport: { width: number; height: number };
  inset?: CommentCardInset;
}): { left: number; top: number; width: number; maxHeight: number; corner: CommentCardCorner; origin: string } {
  const gap = 8;
  const { rect, rail } = anchor;
  const minLeft = inset.left ?? gap;
  const minTop = inset.top ?? gap;
  const right = viewport.width - (inset.right ?? gap);
  const bottom = viewport.height - (inset.bottom ?? gap);
  const preferred = size.width || (kind === "composer" ? 288 : 340);
  const width = Math.min(rail?.width ?? preferred, Math.max(0, right - minLeft));
  const maxHeight = Math.max(0, bottom - minTop);
  const height = Math.min(size.height, maxHeight);
  const clampLeft = (x: number) => Math.max(minLeft, Math.min(x, right - width));
  const clampTop = (y: number) => Math.max(minTop, Math.min(y, bottom - height));

  if (rail) return { left: clampLeft(rail.left), top: clampTop(rect.top), width, maxHeight, corner: "none", origin: "100% 0" };

  const beside = anchor.attach === "pin" && rect.right + gap + width <= right;
  const aligned = anchor.attach === "text" ? rect.left : right - width;
  const left = clampLeft(beside ? rect.right + gap : aligned);
  const below = rect.bottom + gap;
  const above = rect.top - gap - height;
  const stacked = below + height <= bottom || above < minTop ? below : above;
  const top = clampTop(beside ? rect.top : stacked);
  const x = (rect.left + rect.right) / 2 - left;
  const y = (rect.top + rect.bottom) / 2 - top;
  const corner: CommentCardCorner = `${y > height / 2 ? "bottom" : "top"}-${x > width / 2 ? "right" : "left"}`;
  const origin = beside ? `0 ${y}px` : `${x}px ${y > height / 2 ? height + gap : -gap}px`;
  return { left, top, width, maxHeight, corner, origin };
}

export type CommentCardPlacement = ReturnType<typeof placeCommentCard>;

/** Place the card again when the page scrolls, the window resizes, or the card changes height. Returns the cleanup. */
export function followCommentCard(element: HTMLElement, input: () => { kind: CommentCardKind; anchor: CommentCardAnchor; inset?: CommentCardInset }, apply: (placement: CommentCardPlacement) => void) {
  const place = () => apply(placeCommentCard({
    ...input(),
    size: { width: 0, height: element.offsetHeight },
    viewport: { width: window.innerWidth, height: window.innerHeight },
  }));
  let frame = 0;
  const schedule = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      place();
    });
  };
  place();
  const observer = new ResizeObserver(place);
  observer.observe(element, { box: "border-box" });
  window.addEventListener("scroll", schedule, { capture: true, passive: true });
  window.addEventListener("resize", schedule, { passive: true });
  return Object.assign(() => {
    cancelAnimationFrame(frame);
    frame = 0;
    observer.disconnect();
    window.removeEventListener("scroll", schedule, true);
    window.removeEventListener("resize", schedule);
  }, { place });
}

/** The inline style of a card placed beside its anchor, or `undefined` when the host owns the layout. */
export function commentCardStyle(card: CommentCardPlacement | undefined) {
  return card ? {
    "--vh-card-available-height": `${card.maxHeight}px`,
    position: "fixed" as const,
    left: `${card.left}px`,
    top: `${card.top}px`,
    width: `${card.width}px`,
    transformOrigin: card.origin,
  } : undefined;
}

/** True when a key press on the card asks it to close. */
export const closesCommentCard = (event: KeyboardEvent) => event.key === "Escape" && !event.defaultPrevented && !event.isComposing;

/** The placeholder and expanded state of a card composer. */
export function commentCardComposerView(context: PlaceholderContext | undefined, files: number) {
  const given = context ?? { pin: true };
  const count = files || given.files;
  return { expanded: Boolean(count || given.suggesting), placeholder: commentPlaceholder({ ...given, files: count }) };
}
