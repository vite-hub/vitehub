// @vitest-environment happy-dom

import type { Node } from "comark";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { h, type VNode } from "vue";
import MarkdownCodeBlock from "../registry/markdown/MarkdownCodeBlock.vue";
import { markdownCodeView, type MarkdownCodeView } from "../src/internal/markdown-code-core.ts";
import { mountTest } from "./support/dom.ts";

const line = (classes: string, value: string, number?: number): Node => ["span", { class: `line ${classes}`.trim(), ...(number === undefined ? {} : { "data-line": String(number) }) }, `${value}\n`];
const fold = (...inner: Node[]): Node => ["details", { class: "ck-fold" }, ["summary", {}, "2 collapsed lines"], ...inner];
const fence = (...children: Node[]): Node[] => [["code", { class: "language-ts" }, ...children]];

function lines(view: MarkdownCodeView) {
  return view.items.flatMap(item => (item.type === "line" ? [item] : item.type === "fold" ? item.items.filter(inner => inner.type === "line") : []));
}

function vnode(node: Node): VNode | string {
  if (typeof node === "string") return node;
  const [tag, props, ...children] = node;
  return h(tag as string, props, children.map(vnode));
}

describe("markdownCodeView", () => {
  it("leaves out removed lines and fold summaries from the copied text", () => {
    const view = markdownCodeView(fence(line("ck-del", "old"), line("ck-ins", "new"), fold(line("diff remove", "before"), line("diff add", "after")), line("", "same")));
    expect(view.copied).toBe("new\nafter\nsame");
    expect(lines(view).map(item => item.kind)).toEqual(["removed", "added", "removed", "added", undefined]);
  });

  it("splits a fence without line spans on its newlines", () => {
    const view = markdownCodeView(fence("one\ntwo\n"));
    expect(view.copied).toBe("one\ntwo");
    expect(view.items).toEqual([
      { type: "line", kind: undefined, line: undefined, nodes: ["one"] },
      { type: "line", kind: undefined, line: undefined, nodes: ["two"] },
    ]);
    expect(view.start).toBe(1);
  });

  it("counts from the first line number, also when a fold comes first", () => {
    expect(markdownCodeView(fence(line("", "five", 5), line("", "six", 6))).start).toBe(5);
    const view = markdownCodeView(fence(fold(line("", "two", 2), line("", "three", 3)), line("", "four", 4)));
    expect(view.start).toBe(2);
    expect(view.items.map(item => item.type)).toEqual(["fold", "line"]);
    expect(view.items[0]).toMatchObject({ props: { class: "ck-fold" } });
    expect(lines(view).map(item => item.line)).toEqual(["2", "3", "4"]);
  });

  it("drops the closing newline of a line and keeps inline nodes whole", () => {
    const token: Node = ["span", { style: "color:red" }, "const"];
    const view = markdownCodeView(fence(["span", { class: "line" }, token, " x\n"]));
    expect(lines(view)[0]?.nodes).toEqual([token, " x"]);
    expect(markdownCodeView(fence(["span", { class: "line" }, "\n"])).items[0]).toMatchObject({ nodes: [] });
  });

  it("walks the children of the pre when there is no code element", () => {
    const view = markdownCodeView([line("", "a"), line("highlight", "b")]);
    expect(view.copied).toBe("a\nb");
    expect(lines(view).map(item => item.kind)).toEqual([undefined, "highlighted"]);
  });

  it("agrees with the Vue code block on lines, kinds, numbers and copied text", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    onTestFinished(() => writeText.mockRestore());
    const children = fence(line("ck-del", "old", 1), line("ck-ins", "new", 2), fold(line("", "a", 3), line("highlight", "b", 4)), line("", "same", 5));
    const wrapper = mountTest(() => h(MarkdownCodeBlock, { numbers: 1 }, () => children.map(vnode)));
    const view = markdownCodeView(children);
    const rendered = [...wrapper.element.querySelectorAll("[data-slot='code-block-line']")].map(element => ({ kind: element.getAttribute("data-kind") ?? undefined, line: element.getAttribute("data-line") ?? undefined }));
    expect(rendered).toEqual(lines(view).map(item => ({ kind: item.kind, line: item.line })));
    await wrapper.get("button[aria-label='Copy code']").trigger("click");
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(view.copied));
  });
});
