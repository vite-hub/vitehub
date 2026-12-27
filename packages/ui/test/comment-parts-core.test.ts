import type { CommentThread } from "@vite-hub/comments/client";
import { describe, expect, it, vi } from "vitest";
import {
  commentFilterItems,
  commentIconPath,
  commentListEmpty,
  commentPinLabel,
  commentSelectionActions,
  commentTriggerName,
  createPinHover,
  selectCommentRow,
} from "../src/internal/comment-parts-core.ts";

const thread = (subjectId: string) => ({ id: "t1", subject: { kind: "page", id: subjectId } }) as CommentThread;
const click = (given: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; button: number }> = {}) => ({
  button: 0,
  ctrlKey: false,
  metaKey: false,
  preventDefault: vi.fn(),
  shiftKey: false,
  ...given,
});

describe("comment parts core", () => {
  it("draws a filled bubble only when active", () => {
    expect(commentIconPath(true)).not.toBe(commentIconPath(false));
    expect(commentIconPath()).toBe(commentIconPath(false));
  });

  it("names a pin by its number, author, excerpt and status", () => {
    expect(commentPinLabel({ draft: true, number: 3, status: "open" })).toBe("New comment");
    expect(commentPinLabel({ author: { id: "a", name: "Ana Ruiz" }, draft: false, excerpt: "Check the price", number: 2, status: "resolved" })).toBe("Comment 2 by Ana Ruiz: Check the price, resolved");
    expect(commentPinLabel({ draft: false, status: "open" })).toBe("Comment");
  });

  it("leaves a pin only when neither the pointer nor the keyboard is on it", () => {
    const host = { hover: vi.fn(), leave: vi.fn() };
    const pin = createPinHover(host);
    pin.pointerenter();
    pin.focus();
    pin.pointerleave();
    expect(host.leave).not.toHaveBeenCalled();
    pin.blur();
    expect(host.leave).toHaveBeenCalledTimes(1);
    pin.pointerenter();
    pin.focus();
    pin.blur();
    expect(host.leave).toHaveBeenCalledTimes(1);
    pin.pointerleave();
    expect(host.leave).toHaveBeenCalledTimes(2);
    expect(host.hover).toHaveBeenCalledTimes(4);
  });

  it("names the trigger with its open count and the comments that are new", () => {
    expect(commentTriggerName({})).toEqual({ fresh: 0, name: "Comments" });
    expect(commentTriggerName({ count: 2, unseen: 1 })).toEqual({ fresh: 1, name: "Comments, 2 open, 1 new since you last looked" });
    expect(commentTriggerName({ active: true, count: 2, unseen: 1 })).toEqual({ fresh: 0, name: "Comments, 2 open" });
  });

  it("offers Suggest only when the bar suggests", () => {
    expect(commentSelectionActions(false).map((action) => action.name)).toEqual(["comment"]);
    expect(commentSelectionActions(true).map((action) => action.name)).toEqual(["comment", "suggest"]);
  });

  it("counts the open and resolved comments, and leaves Mine without a count", () => {
    expect(commentFilterItems({ open: 2, resolved: 1 })).toEqual([
      { count: 2, key: "open", label: "Open" },
      { count: 1, key: "resolved", label: "Resolved" },
      { key: "mine", label: "Mine" },
    ]);
  });

  it("says why the list is empty", () => {
    expect(commentListEmpty({ status: "loading", threads: 0 })).toBe("Loading comments.");
    expect(commentListEmpty({ status: "loading", threads: 1 })).toBe("No comments here.");
    expect(commentListEmpty({ status: "error", threads: 0 })).toBe("The comments could not load.");
    expect(commentListEmpty({ status: "ready", threads: 0 })).toBe("No comments here.");
  });

  describe("selectCommentRow", () => {
    const state = (close = true) => ({ close: vi.fn(() => close), link: vi.fn(() => "/other#t1"), open: vi.fn(), subject: { id: "/", kind: "page" } });

    it("opens a thread of this page and scrolls to it", () => {
      const comments = state();
      const event = click();
      selectCommentRow(comments, thread("/"), event, undefined);
      expect(event.preventDefault).toHaveBeenCalled();
      expect(comments.open).toHaveBeenCalledWith(expect.objectContaining({ id: "t1" }), { scroll: true });
    });

    it("goes to the page of another thread once the open composer lets go", () => {
      const navigate = vi.fn();
      selectCommentRow(state(), thread("/other"), click(), navigate);
      expect(navigate).toHaveBeenCalledWith("/other#t1");
      const held = vi.fn();
      selectCommentRow(state(false), thread("/other"), click(), held);
      expect(held).not.toHaveBeenCalled();
    });

    it("leaves a modified or non-primary click to the browser", () => {
      for (const given of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
        const comments = state();
        const event = click(given);
        selectCommentRow(comments, thread("/"), event, undefined);
        expect(event.preventDefault).not.toHaveBeenCalled();
        expect(comments.open).not.toHaveBeenCalled();
      }
    });
  });
});
