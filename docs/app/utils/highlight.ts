import type { HighlighterCore } from "shiki/core";
import { escapeHtml, plainLines } from "./highlight-plain";
import type { HighlightLang } from "./highlight-plain";

let highlighter: Promise<HighlighterCore> | undefined;

function loadHighlighter(): Promise<HighlighterCore> {
  highlighter ??= Promise.all([import("shiki/core"), import("shiki/engine/javascript")]).then(([{ createHighlighterCore }, { createJavaScriptRegexEngine }]) =>
    createHighlighterCore({
      themes: [import("shiki/themes/github-light-default.mjs"), import("shiki/themes/github-dark-default.mjs")],
      langs: [import("shiki/langs/markdown.mjs"), import("shiki/langs/typescript.mjs"), import("shiki/langs/vue.mjs")],
      engine: createJavaScriptRegexEngine(),
    }));
  return highlighter;
}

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
  return (html.match(/<code>([\s\S]*)<\/code>/)?.[1] ?? "").replaceAll("</span>\n<span class=\"line", "\n</span><span class=\"line");
}
