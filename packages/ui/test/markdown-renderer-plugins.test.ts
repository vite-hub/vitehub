import { h } from "vue";
import { describe, expect, it } from "vitest";
import { MarkdownRenderer } from "../src/markdown.ts";
import { renderSSR } from "./support/dom.ts";

describe("MarkdownRenderer plugins", () => {
  it("renders Markdown formatting in plain strings", async () => {
    await expect(renderSSR(() => h(MarkdownRenderer, { value: "Hello **world**" }))).resolves.toContain("<p>Hello <strong>world</strong></p>");
  });

  it("still parses Comark UI blocks in Markdown strings", async () => {
    await expect(renderSSR(() => h(MarkdownRenderer, { value: "::card\nContent\n::" }))).resolves.toContain('class="ccr"');
  });

  it("rejects a plugin named html instead of dropping it", async () => {
    const html = { name: "html" };
    await expect(renderSSR(() => h(MarkdownRenderer, { value: "<b>hi</b>", plugins: [html] }))).rejects.toMatchObject({ code: "UI_R0002" });
  });
});
