// @vitest-environment happy-dom

import { renderToString } from "@vue/server-renderer";
import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { createSSRApp, h } from "vue";
import MarkdownCodeBlock from "../registry/markdown/MarkdownCodeBlock.vue";
import { Markdown } from "../src/components/markdown.ts";

describe("Markdown code fences", () => {
  it("copies added and unchanged code, including inside folds", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const line = (classes: string, value: string) => h("span", { class: `line ${classes}` }, `${value}\n`);
    const wrapper = mount(() => h(MarkdownCodeBlock, () => h("code", [
      line("ck-del", "old"),
      line("ck-ins", "new"),
      h("details", [h("summary", "Folded lines"), line("diff remove", "before"), line("diff add", "after")]),
      line("", "same"),
    ])));
    try {
      await wrapper.get("button[aria-label='Copy code']").trigger("click");
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("new\nafter\nsame"));
    } finally {
      wrapper.unmount();
      writeText.mockRestore();
    }
  });

  it("keeps the source line numbers on both sides of a closed fold", async () => {
    const value = "```ts showLineNumbers collapse={2-3}\none\ntwo\nthree\nfour\n```";
    const html = await renderToString(createSSRApp({ render: () => h(Markdown, { value }) }));
    expect(html).toContain("<details");
    expect(html).toMatch(/<\/details>\s*<span data-slot="code-block-line" data-line="4">/);
    expect(Array.from(html.matchAll(/data-slot="code-block-line" data-line="(\d+)"/g), match => match[1])).toEqual(["1", "2", "3", "4"]);
  });
});
