// @vitest-environment happy-dom

import { flushPromises, mount } from "@vue/test-utils";
import { renderToString } from "@vue/server-renderer";
import { createSSRApp, defineComponent, h } from "vue";
import { describe, expect, it, vi } from "vitest";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
  useHighlightedCode,
} from "../src/index.ts";

describe("CodeBlock", () => {
  it("renders the shadcn/ui slots, tone, and size", () => {
    const wrapper = mount(() =>
      h(CodeBlock, { size: "sm", tone: "error" }, () => [
        h(CodeBlockHeader, () => [h(CodeBlockTitle, () => "stderr"), h(CodeBlockActions)]),
        h(CodeBlockContent, { wrap: true }, () => "Error: missing lockfile"),
      ]),
    );

    expect(wrapper.get("[data-slot=code-block]").attributes()).toMatchObject({ "data-size": "sm", "data-tone": "error" });
    const content = wrapper.get("[data-slot=code-block-content]");
    expect(content.element.tagName).toBe("PRE");
    expect(content.attributes()).toMatchObject({ "data-wrap": "", dir: "ltr", tabindex: "0" });
    expect(content.get("code[data-slot=code-block-code]").text()).toBe("Error: missing lockfile");
  });

  it("splits plain text into numbered lines from the start line", () => {
    const wrapper = mount(() => h(CodeBlockContent, { lineNumbers: true, startLine: 41 }, () => "one\n\nthree\n"));

    const content = wrapper.get("[data-slot=code-block-content]");
    expect(content.attributes("data-numbered")).toBe("");
    expect(content.attributes("style")).toContain("counter-reset: line 40");
    const lines = wrapper.findAll("[data-slot=code-block-line]");
    expect(lines.map((line) => line.text())).toEqual(["one", "", "three"]);
    expect(lines[1]!.get("[data-slot=code-block-line-content]").element.textContent).toBe("\n");
  });

  it("marks diff lines", () => {
    const wrapper = mount(() =>
      h(CodeBlockContent, () => [
        h(CodeBlockLine, { kind: "removed" }, () => "- old"),
        h(CodeBlockLine, { kind: "added" }, () => "+ new"),
        h(CodeBlockLine, () => "same"),
      ]),
    );
    expect(wrapper.findAll("[data-slot=code-block-line]").map((line) => line.attributes("data-kind"))).toEqual(["removed", "added", undefined]);
  });

  it("defaults to the md size and the neutral tone", () => {
    const wrapper = mount(() => h(CodeBlock));
    expect(wrapper.get("[data-slot=code-block]").attributes()).toMatchObject({ "data-size": "md", "data-tone": "neutral" });
  });

  it("copies the value through CopyButton and announces it", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const wrapper = mount(() => h(CodeBlockCopyButton, { value: "pnpm test" }), { attachTo: document.body });

    const button = wrapper.get("button[data-slot=copy-button]");
    expect(button.attributes()).toMatchObject({ "aria-label": "Copy", "data-size": "xs", "data-variant": "ghost" });
    await button.trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith("pnpm test");
    expect(wrapper.get("[data-slot=copy-button]").attributes("data-copied")).toBe("");
    expect(wrapper.findAll("[data-slot=copy-button-icon]").at(-1)?.classes()).toContain("lucide-check");
    await vi.waitFor(() => expect(document.querySelector("[data-slot=live-announcer]")?.textContent).toBe("Copied"));
    wrapper.unmount();
  });
});

describe("useHighlightedCode", () => {
  const Highlighted = defineComponent({
    props: { code: { required: true, type: String }, language: { required: true, type: String } },
    setup(props) {
      const lines = useHighlightedCode(() => props.code, () => props.language);
      return () => h(CodeBlockContent, () => lines.value.map((line, index) => h(CodeBlockLine, { key: index }, () => line)));
    },
  });

  async function hydrate(code: string, language: string) {
    const app = () => h(Highlighted, { code, language });
    const html = await renderToString(createSSRApp(app));
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.append(container);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    createSSRApp(app).mount(container);
    return { container, html, warn };
  }

  it("renders plain lines on the server, hydrates without a mismatch, and colors after mount", async () => {
    const { container, html, warn } = await hydrate('const a = "b"\nexport { a }', "ts");
    expect(html.match(/data-slot="code-block-line"/g)).toHaveLength(2);
    expect(html).not.toContain("--shiki-light");
    await vi.waitFor(() => expect(container.innerHTML).toContain("--shiki-light:"), { timeout: 5_000 });
    expect(container.innerHTML).toContain("--shiki-dark:");
    expect(warn.mock.calls.flat().join(" ")).not.toMatch(/hydration/i);
    warn.mockRestore();
    container.remove();
  });

  it("starts with plain lines in the browser and renders unknown languages as text", async () => {
    const wrapper = mount(Highlighted, { props: { code: "plain\ntext", language: "brainfuck" } });
    await flushPromises();
    expect(wrapper.findAll("[data-slot=code-block-line]").map((line) => line.text())).toEqual(["plain", "text"]);
    expect(wrapper.html()).not.toContain("--shiki-light");
  });

  it("preserves output after an ST-terminated OSC sequence", async () => {
    const { html, container } = await hydrate("\u001b]0;title\u001b\\visible output\u0007", "ansi");
    expect(html).toContain("visible output");
    expect(html).not.toContain("title");
    container.remove();
  });

  it("drops ANSI escape codes from plain text and renders their colors after mount", async () => {
    const { container, html, warn } = await hydrate("\u001b[31mfailed\u001b[0m", "ansi");
    expect(html).toContain("failed");
    expect(html).not.toContain("\u001b[");
    await vi.waitFor(() => expect(container.innerHTML).toContain("--shiki-light:"), { timeout: 5_000 });
    expect(container.textContent).toBe("failed");
    expect(warn.mock.calls.flat().join(" ")).not.toMatch(/hydration/i);
    warn.mockRestore();
    container.remove();
  });
});
