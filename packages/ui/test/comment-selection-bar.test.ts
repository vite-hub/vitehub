// @vitest-environment happy-dom

import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { CommentSelectionBar } from "../registry/comments/index.ts";

describe("CommentSelectionBar", () => {
  it("shows Comment, and Suggest only when the page takes suggestions", () => {
    const bar = mount(CommentSelectionBar);
    expect(bar.attributes()).toMatchObject({ "aria-label": "Selected text", "data-side": "top", "data-slot": "comment-selection-bar", role: "group" });
    const actions = () => bar.findAll("[data-slot='comment-selection-bar-action']");
    expect(actions().map((action) => [action.text(), action.attributes("aria-keyshortcuts")])).toEqual([["Comment", "C"]]);
    expect(actions()[0]!.attributes("title")).toBe("Comment on the selected text (C)");
    const below = mount(CommentSelectionBar, { props: { side: "bottom", suggest: true } });
    expect(below.attributes("data-side")).toBe("bottom");
    expect(below.findAll("[data-slot='comment-selection-bar-action']").map((action) => [action.text(), action.attributes("aria-keyshortcuts"), action.attributes("data-action")])).toEqual([
      ["Comment", "C", "comment"],
      ["Suggest", "E", "suggest"],
    ]);
  });

  it("emits the action that was clicked", async () => {
    const bar = mount(CommentSelectionBar, { props: { suggest: true } });
    await bar.find("[data-action='suggest']").trigger("click");
    await bar.find("[data-action='comment']").trigger("click");
    expect(Object.keys(bar.emitted()).filter((name) => name === "comment" || name === "suggest")).toEqual(["suggest", "comment"]);
    expect(bar.emitted("comment")).toHaveLength(1);
    expect(bar.emitted("suggest")).toHaveLength(1);
  });

  it("keeps the page's selection on a press", () => {
    const bar = mount(CommentSelectionBar);
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    bar.find("[data-action='comment']").element.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
  });
});
