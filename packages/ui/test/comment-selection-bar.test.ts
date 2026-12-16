// @vitest-environment happy-dom

import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { defineAsyncComponent, defineComponent, h, inject } from "vue";
import { CommentSelectionBar as RegistrySelectionBar } from "../registry/comments/index.ts";
import { CommentSelectionBar } from "../src/components/comments.ts";
import { ViteHubTooltip as StandaloneTooltip } from "../src/standalone/parts.ts";

const UTooltip = defineComponent({
  setup: (_props, { slots }) => () => h("span", { "data-tooltip": "" }, [slots.default?.(), h("span", { "data-tip": "" }, slots.content?.())]),
});

describe("CommentSelectionBar", () => {
  it("shows Comment, and Suggest only when the page takes suggestions", async () => {
    const bar = mount(CommentSelectionBar);
    expect(bar.attributes()).toMatchObject({ "aria-label": "Selected text", "data-side": "top", "data-slot": "comment-selection-bar", role: "group" });
    expect(bar.attributes("data-motion-appear"), "it shows at once, with no appear motion").toBeUndefined();
    const actions = () => bar.findAll("[data-slot='comment-selection-bar-action']");
    await vi.waitFor(() => expect(actions()).toHaveLength(1));
    expect(actions().map((action) => [action.text(), action.attributes("aria-keyshortcuts")])).toEqual([["Comment", "C"]]);
    expect(actions()[0]!.attributes("title")).toBeUndefined();
    await bar.setProps({ side: "bottom", suggest: true });
    expect(bar.attributes("data-side")).toBe("bottom");
    await vi.waitFor(() => expect(actions()).toHaveLength(2));
    expect(actions().map((action) => [action.text(), action.attributes("aria-keyshortcuts"), action.attributes("data-action")])).toEqual([
      ["Comment", "C", "comment"],
      ["Suggest", "E", "suggest"],
    ]);
  });

  it("emits the action that was clicked", async () => {
    const bar = mount(RegistrySelectionBar, { props: { suggest: true } });
    await bar.find("[data-action='suggest']").trigger("click");
    await bar.find("[data-action='comment']").trigger("click");
    expect(Object.keys(bar.emitted()).filter((name) => name === "comment" || name === "suggest")).toEqual(["suggest", "comment"]);
    expect(bar.emitted("comment")).toHaveLength(1);
    expect(bar.emitted("suggest")).toHaveLength(1);
  });

  it("keeps the page's selection on a press", () => {
    const bar = mount(RegistrySelectionBar);
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    bar.find("[data-action='comment']").element.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
  });

  it("keeps native hints and supports icon slots in the registry item", () => {
    const bar = mount(RegistrySelectionBar, { slots: { "comment-icon": () => h("span", { "data-custom-icon": "" }) } });
    const action = bar.find("[data-action='comment']");
    expect(action.attributes("title")).toBe("Comment on the selected text (C)");
    expect(action.find("[data-custom-icon]").exists()).toBe(true);
  });

  it("puts the hint and the key in a tooltip when the app has one", () => {
    const bar = mount(CommentSelectionBar, { global: { stubs: { ViteHubTooltip: UTooltip } }, props: { suggest: true } });
    expect(bar.findAll("[data-tip]").map((tip) => tip.text())).toEqual(["Comment on the selected textC", "Suggest new wordsE"]);
    expect(bar.findAll("[data-slot='comment-selection-bar-kbd']").map((key) => key.text())).toEqual(["C", "E"]);
    expect(bar.find("[data-action='comment']").attributes("title")).toBeUndefined();
  });

  const ProvidedTooltip = defineComponent({
    setup(_props, { slots }) {
      if (!inject("tooltip", false)) throw new Error("Missing tooltip provider");
      return () => h("span", { "data-tooltip": "" }, slots.default?.());
    },
  });

  it.each([false, true])("shows titled actions when a registered tooltip has no provider (async: %s)", async (lazy) => {
    const tooltip = lazy ? defineAsyncComponent(() => Promise.resolve(ProvidedTooltip)) : ProvidedTooltip;
    const bar = mount(CommentSelectionBar, { global: { stubs: { ViteHubTooltip: tooltip } }, props: { suggest: true } });
    await flushPromises();
    expect(bar.findAll("[data-slot='comment-selection-bar-action']").map((action) => [action.text(), action.attributes("title")])).toEqual([
      ["Comment", "Comment on the selected text (C)"],
      ["Suggest", "Suggest new words (E)"],
    ]);
    await bar.find("[data-action='suggest']").trigger("click");
    expect(bar.emitted("suggest")).toHaveLength(1);
  });

  it("keeps clickable, titled actions with the standalone overlay's tooltip", async () => {
    const bar = mount(CommentSelectionBar, { global: { stubs: { ViteHubTooltip: StandaloneTooltip } }, props: { suggest: true } });
    expect(bar.findAll("[data-slot='comment-selection-bar-action']").map((action) => [action.text(), action.attributes("title")])).toEqual([
      ["Comment", "Comment on the selected text (C)"],
      ["Suggest", "Suggest new words (E)"],
    ]);
    await bar.find("[data-action='comment']").trigger("click");
    expect(bar.emitted("comment")).toHaveLength(1);
  });

  it("uses the registered tooltip inside its provider", async () => {
    const bar = mount(CommentSelectionBar, { global: { provide: { tooltip: true }, stubs: { ViteHubTooltip: ProvidedTooltip } } });
    await bar.vm.$nextTick();
    const action = bar.find("[data-action='comment']");
    expect(action.attributes("title")).toBeUndefined();
    expect(bar.find("[data-tooltip] [data-action=comment]").exists()).toBe(true);
  });
});
