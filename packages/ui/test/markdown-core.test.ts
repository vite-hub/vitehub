import { describe, expect, it } from "vitest";
import { rejectHtmlPlugin, resolveMarkdownComponents, type MarkdownPlugin } from "../src/internal/markdown-core.ts";
import { loadKatex, markdownPlugins, markdownPresetOptions, mathView, type Katex } from "../src/internal/markdown-string-core.ts";

const plugin = (name: string, mark?: string): MarkdownPlugin => ({ name, ...(mark ? { autoClose: { bracketMath: mark === "on" } } : {}) });
const names = (plugins: readonly MarkdownPlugin[]) => plugins.map(item => item.name);
const builtIn = ["frontmatter", "linkify", "alert", "task-list", "components", "attributes"];

describe("markdown core", () => {
  it("puts the caller's components over the base ones, under both names that Comark looks up", () => {
    const base = { ProsePre: "lazy pre", ProseTable: "lazy table", "typeset-styles": "styles" };
    expect(resolveMarkdownComponents(base, { pre: "own pre", "code-group": "own group" })).toEqual({
      CodeGroup: "own group",
      Pre: "own pre",
      ProseTable: "lazy table",
      "code-group": "own group",
      pre: "own pre",
      "typeset-styles": "styles",
    });
    expect(resolveMarkdownComponents(base, undefined)).toEqual(base);
    expect(base).toHaveProperty("ProsePre", "lazy pre");
  });

  it("refuses a plugin named html and nothing else", () => {
    expect(() => rejectHtmlPlugin([plugin("mention"), plugin("html")])).toThrow("does not take a plugin named `html`");
    expect(() => rejectHtmlPlugin([plugin("mention")])).not.toThrow();
    expect(() => rejectHtmlPlugin(undefined)).not.toThrow();
  });
});

describe("markdown string core", () => {
  it("orders the built-in plugins, the preset and math, one per name", () => {
    const plugins = markdownPlugins([plugin("badge"), plugin("alert", "on"), plugin("badge", "on")], undefined);
    expect(names(plugins)).toEqual([...builtIn, "badge", "vitehub-math"]);
    expect(plugins[2]).toHaveProperty("autoClose");
    expect(plugins.at(-2)).toHaveProperty("autoClose");
    expect(names(markdownPlugins([], undefined))).toEqual(names(markdownPlugins([], [])));
  });

  it("replaces a plugin of the same name in place and adds a new one last", () => {
    const linkify = plugin("linkify", "on");
    const math = plugin("vitehub-math", "on");
    const plugins = markdownPlugins([plugin("badge")], [linkify, plugin("mention"), math]);
    expect(names(plugins)).toEqual([...builtIn, "badge", "vitehub-math", "mention"]);
    expect(plugins[1]).toBe(linkify);
    expect(plugins.at(-2)).toBe(math);
  });

  it("refuses a caller's html plugin and drops one from the preset", () => {
    expect(() => markdownPlugins([], [plugin("html")])).toThrow("does not take a plugin named `html`");
    expect(names(markdownPlugins([plugin("html")], undefined))).not.toContain("html");
  });

  it("turns off every preset feature that downloads, draws, fetches or renders HTML", () => {
    expect(markdownPresetOptions).toEqual({ badge: { download: false }, chips: { download: false }, diagrams: { draw: false }, github: { html: false }, icon: { fetch: false }, math: false });
  });

  it("shows the source until KaTeX is there, and when KaTeX refuses the formula", () => {
    const calls: unknown[] = [];
    const katex = {
      renderToString(content: string, options: unknown) {
        calls.push(options);
        if (content === "\\bad") throw new Error("refused");
        return `<span class="katex">${content}</span>`;
      },
    } as Katex;
    expect(mathView(undefined, "x^2", "math inline")).toEqual({ block: false, html: undefined });
    expect(mathView(katex, "x^2", "math inline")).toEqual({ block: false, html: "<span class=\"katex\">x^2</span>" });
    expect(mathView(katex, "x^2", "math block")).toEqual({ block: true, html: "<span class=\"katex\">x^2</span>" });
    expect(mathView(katex, "\\bad", "math block")).toEqual({ block: true, html: undefined });
    expect(calls[0]).toEqual({ displayMode: false, maxExpand: 1000, throwOnError: true, trust: false });
    expect(calls[1]).toMatchObject({ displayMode: true });
  });

  it("loads KaTeX once", async () => {
    const first = loadKatex();
    expect(loadKatex()).toBe(first);
    expect(mathView(await first, "x^2", "math inline").html).toContain("katex");
  });
});
