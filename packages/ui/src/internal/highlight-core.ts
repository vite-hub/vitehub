import type { HighlighterCore, LanguageRegistration } from "@shikijs/core";

type LanguageModule = { default: LanguageRegistration[] };

export interface HighlightedToken {
  content: string;
  style?: Record<string, string>;
}

export type HighlightedLine = readonly HighlightedToken[];

const ansiLanguage: LanguageRegistration = { name: "ansi", patterns: [], repository: {}, scopeName: "source.ansi" };

const languages = new Map<string, () => Promise<LanguageModule>>(Object.entries({
  bash: () => import("shiki/langs/bash.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  vue: () => import("shiki/langs/vue.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
}));

const aliases = new Map(Object.entries({ js: "javascript", md: "markdown", sh: "bash", shell: "bash", ts: "typescript", yml: "yaml" }));

let highlighter: Promise<HighlighterCore> | undefined;

function loadHighlighter(): Promise<HighlighterCore> {
  highlighter ??= Promise.all([
    import("@shikijs/core"),
    import("shiki/engine/javascript"),
    import("shiki/themes/github-light-default.mjs"),
    import("shiki/themes/github-dark-default.mjs"),
  ]).then(([{ createHighlighterCore }, { createJavaScriptRegexEngine }, light, dark]) =>
    createHighlighterCore({ engine: createJavaScriptRegexEngine(), langs: [], themes: [light.default, dark.default] }),
  ).catch((error: unknown) => {
    highlighter = undefined;
    throw error;
  });
  return highlighter;
}

// eslint-disable-next-line no-control-regex
const ansiEscapes = /(?:\u001B\]|\u009D)(?:[^\u0007\u001B\u009C]|\u001B(?!\\))*?(?:\u0007|\u001B\\|\u009C)|(?:\u001B\[|\u009B)[0-?]*[ -/]*[@-~]|\u0090[^\u009C\u001B]*(?:\u001B\\|\u009C)/g;

function stripAnsi(code: string): string {
  return code.replace(ansiEscapes, "");
}

/** The lines of `code` as plain text: what the server and the first browser render show. */
export function plainCodeLines(code: string, language: string): HighlightedLine[] {
  const text = language.toLowerCase() === "ansi" ? stripAnsi(code) : code;
  return text.replace(/\n$/, "").split("\n").map((line) => [{ content: line }]);
}

/** Highlights `code` with Shiki. A language Shiki does not load here gives the plain lines. */
export async function highlightCode(code: string, language: string): Promise<HighlightedLine[]> {
  const requested = language.toLowerCase();
  const lang = aliases.get(requested) ?? requested;
  const load = languages.get(lang);
  if (lang !== "ansi" && !load) return plainCodeLines(code, lang);
  const instance = await loadHighlighter();
  if (!instance.getLoadedLanguages().includes(lang)) await instance.loadLanguage(load ? (await load()).default : [ansiLanguage]);
  const source = lang === "ansi" ? stripAnsi(code) : code;
  const { tokens } = instance.codeToTokens(source.replace(/\n$/, ""), {
    defaultColor: false,
    lang,
    themes: { dark: "github-dark-default", light: "github-light-default" },
  });
  return tokens.map((line) => line.map((token) => ({ content: token.content, style: token.htmlStyle })));
}

export interface CodeHighlight {
  /** Highlights this code. A call made before the last one ends is dropped: the last one wins. */
  set: (code: string, language: string) => void;
  /** Drops the pending result. `set` starts again after it. */
  cancel: () => void;
}

/** Calls `onLines` with the highlighted lines of the newest `set` call, and never with an older one. */
export function createCodeHighlight(onLines: (lines: HighlightedLine[]) => void): CodeHighlight {
  let request = 0;
  return {
    cancel: () => {
      request++;
    },
    set: (code, language) => {
      const current = ++request;
      void highlightCode(code, language).then((lines) => {
        if (current === request) onLines(lines);
      }, () => {});
    },
  };
}
