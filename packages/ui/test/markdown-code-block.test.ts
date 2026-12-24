// @vitest-environment happy-dom

import { describe, expect, it, onTestFinished, vi } from "vitest";
import { defineComponent, h, ref } from "vue";
import MarkdownCodeBlock from "../registry/markdown/MarkdownCodeBlock.vue";
import { Markdown } from "../src/components/markdown.ts";
import { mountTest, renderSSR } from "./support/dom.ts";

describe("Markdown code fences", () => {
  it("copies added and unchanged code, including inside folds", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    onTestFinished(() => writeText.mockRestore());
    const line = (classes: string, value: string) => h("span", { class: `line ${classes}` }, `${value}\n`);
    const wrapper = mountTest(() => h(MarkdownCodeBlock, () => h("code", [
      line("ck-del", "old"),
      line("ck-ins", "new"),
      h("details", [h("summary", "Folded lines"), line("diff remove", "before"), line("diff add", "after")]),
      line("", "same"),
    ])));
    await wrapper.get("button[aria-label='Copy code']").trigger("click");
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("new\nafter\nsame"));
  });

  it("updates its lines when only the slot content changes", async () => {
    const lines = ref(["one"]);
    const wrapper = mountTest(() => {
      const current = lines.value.map((value, index) => h("span", { class: "line", "data-line": String(index + 1) }, `${value}\n`));
      return h(MarkdownCodeBlock, () => h("code", current));
    });
    expect(wrapper.findAll("[data-slot='code-block-line']")).toHaveLength(1);

    lines.value = ["one", "two", "three"];
    await wrapper.vm.$nextTick();
    expect(wrapper.findAll("[data-slot='code-block-line']").map(line => line.text())).toEqual(["one", "two", "three"]);
  });

  it("keeps lines, copied text, a diff line and the first line number current while a fence streams in", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    onTestFinished(() => writeText.mockRestore());
    const chunks = ["```ts showLineNumbers [src/a.ts]\nconst one = 1;", "\nconst two = 2;", "\n```", "\n\n```diff\n- old\n+ new\n```"];
    const wrapper = mountTest(defineComponent({
      props: { value: String },
      setup: props => () => h(Markdown, { value: props.value, streaming: true }),
    }), { props: { value: chunks[0] } });
    await vi.waitFor(() => expect(wrapper.findAll("[data-slot='code-block-line']")).toHaveLength(1));

    await wrapper.setProps({ value: chunks.slice(0, 2).join("") });
    await vi.waitFor(() => expect(wrapper.findAll("[data-slot='code-block-line']").map(line => line.text())).toEqual(["const one = 1;", "const two = 2;"]));

    await wrapper.setProps({ value: chunks.slice(0, 3).join("") });
    await wrapper.get("button[aria-label='Copy code']").trigger("click");
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("const one = 1;\nconst two = 2;"));
    expect(wrapper.findAll("[data-slot='code-block-line']")).toHaveLength(2);
    expect(wrapper.get("[data-slot='code-block-content']").attributes("style")).toContain("counter-reset: line 0");

    await wrapper.setProps({ value: chunks.join("") });
    await vi.waitFor(() => expect(wrapper.findAll("[data-slot='code-block-line']")).toHaveLength(4));
    expect(wrapper.findAll("[data-slot='code-block-line']").slice(2).map(line => line.text())).toEqual(["- old", "+ new"]);
  });

  it("keeps the source line numbers on both sides of a closed fold", async () => {
    const value = "```ts showLineNumbers collapse={2-3}\none\ntwo\nthree\nfour\n```";
    const html = await renderSSR(() => h(Markdown, { value }));
    expect(html).toContain("<details");
    expect(html).toMatch(/<\/details>\s*<span data-slot="code-block-line" data-line="4">/);
    expect(Array.from(html.matchAll(/data-slot="code-block-line" data-line="(\d+)"/g), match => match[1])).toEqual(["1", "2", "3", "4"]);
  });
});
