/**
 * Comment cards use viewport coordinates. Hosts supply the anchor and preferred card size.
 * The nearest corner is chosen only after the card fits inside the viewport margins.
 */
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

const gap = 8;

export function placeCommentCard({ kind, anchor, size, viewport, inset = {} }: {
  kind: CommentCardKind;
  anchor: CommentCardAnchor;
  size: { width: number; height: number };
  viewport: { width: number; height: number };
  inset?: CommentCardInset;
}): { left: number; top: number; width: number; maxHeight: number; corner: CommentCardCorner; origin: string } {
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
