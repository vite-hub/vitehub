import { readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { rejectHtmlPlugin, resolveMarkdownComponents, type MarkdownPlugin } from "../src/internal/markdown-core.ts";
import { createMarkdownFeed, loadKatex, markdownParser, markdownPlugins, markdownPresetOptions, mathView, type Katex, type MarkdownParse } from "../src/internal/markdown-string-core.ts";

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

describe("markdown feed", () => {
  function slowParse(wait: number, parsed: string[] = []): MarkdownParse {
    return text => new Promise((resolve) => {
      setTimeout(() => {
        parsed.push(text);
        resolve({ nodes: [["p", {}, text]] } as never);
      }, wait);
    });
  }
  const shown = (documents: unknown[]) => documents.map(document => (document as { nodes: [[string, object, string]] }).nodes[0][2]);

  it("shows progressive results and coalesces superseded chunks during a fast stream", async () => {
    const documents: unknown[] = [];
    const parsed: string[] = [];
    const releases: Array<() => void> = [];
    const parse: MarkdownParse = text => new Promise((resolve) => {
      parsed.push(text);
      releases.push(() => resolve({ nodes: [["p", {}, text]] } as never));
    });
    const feed = createMarkdownFeed(document => documents.push(document), () => undefined);
    feed.connect();
    for (const text of ["a", "ab", "abc", "abcd"]) {
      feed.feed(parse, `${text} `, true);
    }
    expect(parsed).toEqual(["a"]);
    releases.shift()!();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(shown(documents)).toEqual(["a"]);
    expect(parsed).toEqual(["a", "abcd"]);
    releases.shift()!();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(shown(documents)).toEqual(["a", "abcd"]);
  });

  it("coalesces a burst of rapid chunks into at most two parses without dropping the final chunk", async () => {
    const documents: unknown[] = [];
    const parsed: string[] = [];
    const releases: Array<() => void> = [];
    const parse: MarkdownParse = text => new Promise((resolve) => {
      parsed.push(text);
      releases.push(() => resolve({ nodes: [["p", {}, text]] } as never));
    });
    const feed = createMarkdownFeed(document => documents.push(document), () => undefined);
    feed.connect();
    for (let index = 0; index < 50; index++) {
      feed.feed(parse, `chunk-${index}`, index < 49);
    }
    expect(parsed).toEqual(["chunk-0"]);
    releases.shift()!();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(parsed).toEqual(["chunk-0", "chunk-49"]);
    releases.shift()!();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(shown(documents)).toEqual(["chunk-0", "chunk-49"]);
  });

  it("drops the result of a parser that a newer one replaced", async () => {
    const documents: unknown[] = [];
    const feed = createMarkdownFeed(document => documents.push(document), () => undefined);
    feed.connect();
    feed.feed(slowParse(20), "old parser", false);
    feed.feed(slowParse(1), "new parser", false);
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(shown(documents)).toEqual(["new parser"]);
  });

  it("shows nothing before it connects or after its cleanup, and starts again", async () => {
    const documents: unknown[] = [];
    const feed = createMarkdownFeed(document => documents.push(document), () => undefined);
    const parse = slowParse(1);
    feed.feed(parse, "before", false);
    const stop = feed.connect();
    feed.feed(parse, "while connected", false);
    stop();
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(documents).toEqual([]);
    feed.connect();
    feed.feed(parse, "again", false);
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(shown(documents)).toEqual(["again"]);
  });

  it("reports a parse error while connected", async () => {
    const errors: unknown[] = [];
    const feed = createMarkdownFeed(() => undefined, error => errors.push(error));
    feed.connect();
    feed.feed(() => Promise.reject(new Error("refused")), "x", false);
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(errors).toHaveLength(1);
  });

  it("drops the error of a parser that a newer one replaced after the newer one showed", async () => {
    const documents: unknown[] = [];
    const errors: unknown[] = [];
    const feed = createMarkdownFeed(document => documents.push(document), error => errors.push(error));
    feed.connect();
    feed.feed(() => new Promise((_, reject) => setTimeout(() => reject(new Error("late")), 20)), "old parser", false);
    feed.feed(slowParse(1), "new parser", false);
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(shown(documents)).toEqual(["new parser"]);
    expect(errors).toEqual([]);
  });

  it("makes a parser from the plugins of markdownPlugins, with none of Comark's own", async () => {
    const parse = markdownParser([], undefined, [{ name: "mark", post: (state) => { state.tree.meta.marked = true; } }]);
    const document = await parse("# Title\n\nA [link](https://example.com).", { streaming: false });
    expect(document.nodes[0]).toEqual(["h1", { id: "title" }, "Title"]);
    expect(document).toMatchObject({ meta: { marked: true } });
  });

  it("reuses the default plugin list and parser per preset when options and own plugins are empty", () => {
    const preset = [plugin("badge")];
    const pluginsA = markdownPlugins(preset, undefined);
    const pluginsB = markdownPlugins(preset, []);
    expect(pluginsB).toBe(pluginsA);
    const parserA = markdownParser(preset, undefined, undefined);
    const parserB = markdownParser(preset, undefined, []);
    expect(parserB).toBe(parserA);
    expect(markdownParser(preset, { autoClose: false }, undefined)).not.toBe(parserA);
    expect(markdownParser(preset, undefined, [plugin("mention")])).not.toBe(parserA);
  });
});

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const staticImports = (file: string) => [...readFileSync(resolve(root, file), "utf8").matchAll(/^\s*(?:import|export)\s[^;]*?from\s*["']([^"']+)["']/gm)].map(match => match[1] ?? "");

function reachable(entry: string): string[] {
  const seen = new Set<string>();
  const queue = [entry];
  for (let file = queue.pop(); file; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    for (const specifier of staticImports(file)) {
      if (specifier.startsWith(".")) queue.push(relative(root, resolve(root, dirname(file), specifier)));
      else seen.add(specifier);
    }
  }
  return [...seen];
}

describe("markdown loads the parser only for a string", () => {
  it("keeps the parser plugins and KaTeX out of everything that the entry of a document reaches", () => {
    expect(reachable("src/markdown-core.ts").filter(specifier => /plugins|katex|markdown-string/.test(specifier))).toEqual([]);
    expect(reachable("src/markdown-string-core.ts").some(specifier => /plugins/.test(specifier))).toBe(true);
  });

  it.each(["registry/markdown/react/markdown.tsx", "registry/markdown/svelte/Markdown.svelte"])("%s imports the string renderer only when a string comes in", (file) => {
    expect(staticImports(file).filter(specifier => /markdown-string|MarkdownString/i.test(specifier))).toEqual([]);
    expect(readFileSync(resolve(root, file), "utf8")).toMatch(/import\(["']\.\/(?:markdown-string\.tsx|MarkdownString\.svelte)["']\)/);
  });
});
