import { createSSRApp, h } from "vue";
import { renderToString } from "@vue/server-renderer";
import { describe, expect, it } from "vitest";
import { MarkdownRenderer } from "../src/markdown.ts";

describe("MarkdownRenderer plugins", () => {
  it("renders Markdown formatting in plain strings", async () => {
    const render = renderToString(createSSRApp({ render: () => h(MarkdownRenderer, { value: "Hello **world**" }) }));
    await expect(render).resolves.toContain("<p>Hello <strong>world</strong></p>");
  });

  it("still parses Comark UI blocks in Markdown strings", async () => {
    const render = renderToString(createSSRApp({ render: () => h(MarkdownRenderer, {
      value: "::card\nContent\n::",
    }) }));
    await expect(render).resolves.toContain('class="ccr"');
  });

  it("rejects a plugin named html instead of dropping it", async () => {
    const html = { name: "html" };
    const render = renderToString(createSSRApp({ render: () => h(MarkdownRenderer, { value: "<b>hi</b>", plugins: [html] }) }));
    await expect(render).rejects.toMatchObject({ code: "UI_R0002" });
  });
});
