import type { HighlighterCore } from "shiki/core";

let highlighter: Promise<HighlighterCore> | undefined;

export type HighlightLang = "md" | "ts" | "vue";

function loadHighlighter(): Promise<HighlighterCore> {
  highlighter ??= Promise.all([import("shiki/core"), import("shiki/engine/javascript")]).then(([{ createHighlighterCore }, { createJavaScriptRegexEngine }]) =>
    createHighlighterCore({
      themes: [import("shiki/themes/github-light-default.mjs"), import("shiki/themes/github-dark-default.mjs")],
      langs: [import("shiki/langs/markdown.mjs"), import("shiki/langs/typescript.mjs"), import("shiki/langs/vue.mjs")],
      engine: createJavaScriptRegexEngine(),
    }));
  return highlighter;
}

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (char) => `&${({ "&": "amp", "<": "lt", ">": "gt", "\"": "quot" })[char]};`);

/** The language of a file path for `highlightLines()`. Paths without a known extension show as plain text. */
export function langOfPath(path: string): HighlightLang | undefined {
  if (/\.vue$/.test(path)) return "vue";
  if (/\.md$/.test(path)) return "md";
  if (/\.[cm]?[jt]sx?$/.test(path)) return "ts";
  return undefined;
}

/** The text of each line, escaped, for the frame before the highlighted lines are ready. Same lines, same height. */
export function plainLines(code: string): string[] {
  return code.split("\n").map(escapeHtml);
}

/**
 * Highlights code with the same themes as `highlightCodeLines()` and returns the inner HTML of each line, so a
 * component can render the lines itself and mark some of them. Wrap them in an element with `highlightedPreClass`.
 */
export async function highlightLines(code: string, lang: HighlightLang | undefined): Promise<string[]> {
  if (!lang) return plainLines(code);
  const lines = (await loadHighlighter()).codeToTokens(code, {
    lang,
    themes: { light: "github-light-default", dark: "github-dark-default" },
    defaultColor: "light",
  }).tokens;
  return lines.map((tokens) => tokens.map((token) => {
    const style = Object.entries(token.htmlStyle ?? (token.color ? { color: token.color } : {})).map(([key, value]) => `${key}:${value}`).join(";");
    return style ? `<span style="${escapeHtml(style)}">${escapeHtml(token.content)}</span>` : escapeHtml(token.content);
  }).join(""));
}

/**
 * Highlights code with the themes of the docs Markdown (`packages/docs/src/markdown.ts`) and returns the lines inside
 * `<code>`, ready for a `ProsePre` slot. Code highlighted here can replace a Markdown code block without a color change.
 * The JavaScript regex engine needs no WebAssembly, so it runs in the browser and on Workers alike.
 * Lines whose zero-based index is in `marked` get the `is-marked` class.
 */
export async function highlightCodeLines(code: string, lang: HighlightLang, marked?: ReadonlySet<number>): Promise<string> {
  const html = (await loadHighlighter()).codeToHtml(code, {
    lang,
    themes: { light: "github-light-default", dark: "github-dark-default" },
    defaultColor: "light",
    transformers: marked?.size
      ? [{ line(node, line) {
          if (marked.has(line - 1)) this.addClassToHast(node, "is-marked");
        } }]
      : [],
  });
  // Nuxt UI shows each line as a block. A newline between two blocks would render as an empty line, so each line
  // ends with its own newline instead, which also keeps empty lines one line high.
  return (html.match(/<code>([\s\S]*)<\/code>/)?.[1] ?? "").replaceAll("</span>\n<span class=\"line", "\n</span><span class=\"line");
}

/** Classes of a highlighted `pre`, so the theme applies the dark colors. */
export const highlightedPreClass = "shiki shiki-themes github-light-default github-dark-default";
