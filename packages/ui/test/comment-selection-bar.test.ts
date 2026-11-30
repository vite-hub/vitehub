// @vitest-environment happy-dom

import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import { CommentSelectionBar } from "../src/index.ts";
import { ViteHubTooltip as StandaloneTooltip } from "../src/standalone/parts.ts";

const IconStub = defineComponent({ props: { name: String }, setup: (props) => () => h("span", { "data-icon": props.name }) });
const TooltipStub = defineComponent({
  setup: (_props, { slots }) => () => h("span", { "data-tooltip": "" }, [slots.default?.(), h("span", { "data-tip": "" }, slots.content?.())]),
});

describe("CommentSelectionBar", () => {
  it("shows Comment, and Suggest only when the page takes suggestions", async () => {
    const bar = mount(CommentSelectionBar, { global: { stubs: { ViteHubIcon: IconStub } } });
    expect(bar.attributes()).toMatchObject({ "aria-label": "Selected text", "data-side": "top", "data-slot": "comment-selection-bar", role: "group" });
    const actions = () => bar.findAll("[data-slot='comment-selection-bar-action']");
    await vi.waitFor(() => expect(actions()).toHaveLength(1));
    expect(actions().map((action) => [action.text(), action.attributes("aria-keyshortcuts")])).toEqual([["Comment", "C"]]);
    // The ui-sdk tooltip shows the hint and the key, so the button has no title.
    expect(actions()[0]!.attributes("title")).toBeUndefined();
    await bar.setProps({ side: "bottom", suggest: true });
    expect(bar.attributes("data-side")).toBe("bottom");
    expect(actions().map((action) => [action.text(), action.attributes("aria-keyshortcuts"), action.attributes("data-action")])).toEqual([
      ["Comment", "C", "comment"],
      ["Suggest", "E", "suggest"],
    ]);
  });

  it("emits the action that was clicked", async () => {
    const bar = mount(CommentSelectionBar, { global: { stubs: { ViteHubIcon: IconStub } }, props: { suggest: true } });
    await bar.find("[data-action='suggest']").trigger("click");
    await bar.find("[data-action='comment']").trigger("click");
    expect(Object.keys(bar.emitted()).filter((name) => name === "comment" || name === "suggest")).toEqual(["suggest", "comment"]);
    expect(bar.emitted("comment")).toHaveLength(1);
    expect(bar.emitted("suggest")).toHaveLength(1);
  });

  it("keeps the page's selection on a press", () => {
    const bar = mount(CommentSelectionBar, { global: { stubs: { ViteHubIcon: IconStub } } });
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    bar.find("[data-action='comment']").element.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
  });

  it("puts the hint and the key in the tooltip", () => {
    const bar = mount(CommentSelectionBar, { global: { stubs: { ViteHubIcon: IconStub, ViteHubTooltip: TooltipStub } }, props: { suggest: true } });
    expect(bar.findAll("[data-tip]").map((tip) => tip.text())).toEqual(["Comment on the selected textC", "Suggest new wordsE"]);
    expect(bar.findAll("[data-slot='comment-selection-bar-kbd']").map((key) => key.text())).toEqual(["C", "E"]);
    expect(bar.find("[data-action='comment']").attributes("title")).toBeUndefined();
  });

  it("keeps clickable, titled actions with the standalone overlay's tooltip", async () => {
    const bar = mount(CommentSelectionBar, { global: { stubs: { ViteHubIcon: IconStub, ViteHubTooltip: StandaloneTooltip } }, props: { suggest: true } });
    expect(bar.findAll("[data-slot='comment-selection-bar-action']").map((action) => [action.text(), action.attributes("title")])).toEqual([
      ["Comment", "Comment on the selected text (C)"],
      ["Suggest", "Suggest new words (E)"],
    ]);
    await bar.find("[data-action='comment']").trigger("click");
    expect(bar.emitted("comment")).toHaveLength(1);
  });
});
