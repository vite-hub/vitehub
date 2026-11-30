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

export function langOfPath(path: string): HighlightLang | undefined {
  if (path.endsWith(".vue")) return "vue";
  if (path.endsWith(".md")) return "md";
  if (/\.[cm]?[jt]sx?$/.test(path)) return "ts";
  return undefined;
}

export function plainLines(code: string): string[] {
  return code.split("\n").map(escapeHtml);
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

export const highlightedPreClass = "shiki shiki-themes github-light-default github-dark-default";
