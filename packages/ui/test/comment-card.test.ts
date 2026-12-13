import { expect, it } from "vitest";
import { commentImageCover, commentPlaceholder, placeCommentCard, type CommentCardAnchor, type CommentCardInset } from "../src/headless/comment-card.ts";

function place(left: number, top: number, anchor: Partial<CommentCardAnchor> = {}, inset?: CommentCardInset, height = 200) {
  return placeCommentCard({
    kind: "thread",
    anchor: { attach: "pin", rect: { left, top, right: left + 28, bottom: top + 28 }, ...anchor },
    size: { width: 340, height },
    viewport: { width: 800, height: 600 },
    inset,
  });
}

it("fits to the right of a pin up to the last pixel", () => {
  expect(place(416, 60)).toEqual({ left: 452, top: 60, width: 340, maxHeight: 584, corner: "top-left", origin: "0 14px" });
});

it("falls below a pin, then above it, pointing at the nearest corner", () => {
  expect(place(417, 60)).toMatchObject({ left: 452, top: 96, corner: "top-left" });
  expect(place(740, 356)).toMatchObject({ top: 392, corner: "top-right", origin: "302px -8px" });
  expect(place(740, 357)).toMatchObject({ top: 149, corner: "bottom-right", origin: "302px 208px" });
});

it("aligns with the start of selected text below or above it", () => {
  expect(place(40, 100, { attach: "text" })).toMatchObject({ left: 40, top: 136, corner: "top-left" });
  expect(place(40, 500, { attach: "text" })).toMatchObject({ left: 40, top: 292, corner: "bottom-left" });
});

it("clamps both axes and changes the corner after a vertical clamp", () => {
  expect(place(-50, 0, {}, { top: 56, left: 12 })).toMatchObject({ left: 12, top: 56 });
  expect(place(100, 550, {}, { bottom: 20 })).toMatchObject({ left: 136, top: 380, corner: "bottom-left" });
  expect(place(740, 180, {}, { top: 80, bottom: 220, right: 24 })).toMatchObject({ left: 436, top: 180 });
});

it("takes the rail width without a pointed corner and fits a narrow viewport", () => {
  expect(place(40, 70, { rail: { left: 500, width: 210 } })).toEqual({
    left: 500, top: 70, width: 210, maxHeight: 584, corner: "none", origin: "100% 0",
  });
  expect(place(40, 70, { rail: { left: 50, width: 900 } })).toMatchObject({ left: 8, width: 784 });
});

it("caps an oversized card between the vertical insets", () => {
  const inset = { top: 80, bottom: 200 };
  expect(place(100, 300, {}, inset, 360)).toMatchObject({ top: 80, maxHeight: 320, corner: "bottom-left" });
  expect(place(100, 300, { rail: { left: 0, width: 220 } }, inset, 360)).toMatchObject({ top: 80, maxHeight: 320 });
});

it("picks the placeholder from the draft", () => {
  expect(commentPlaceholder({ pin: true })).toBe("Comment, ↵ to send");
  expect(commentPlaceholder({ files: 1, pin: true })).toBe("Add a note (optional)");
  expect(commentPlaceholder({ suggesting: true, quote: true })).toBe("Add a note (optional)");
  expect(commentPlaceholder({ quote: true })).toBe("Add a comment");
  expect(commentPlaceholder({ area: true })).toBe("Comment on this area");
  expect(commentPlaceholder({})).toBe("Comment on this spot");
});

it("centres a zoom on the thumbnail without stretching a portrait or a landscape", () => {
  const tile = { left: 20, top: 40, width: 60, height: 60 };
  expect(commentImageCover(tile, 300, 600)).toEqual({ ...tile, top: 10, height: 120 });
  expect(commentImageCover(tile, 600, 300)).toEqual({ ...tile, left: -10, width: 120 });
});
