import type { HighlighterCore, LanguageRegistration } from "@shikijs/core";

type LanguageModule = { default: LanguageRegistration[] };

export interface HighlightedToken {
  content: string;
  style?: Record<string, string>;
}

export type HighlightedLine = readonly HighlightedToken[];

const HIGHLIGHT_CACHE_LIMIT = 256;
const HIGHLIGHT_CACHE_MAX_LENGTH = 32_768;
const TOKENIZE_TIME_LIMIT = 500;

const highlightCache = new Map<string, HighlightedLine[]>();
const loadingLanguages = new Map<string, Promise<void>>();

function copyLines(lines: HighlightedLine[]): HighlightedLine[] {
  return lines.map(line => line.map(token => ({
    ...token,
    ...(token.style ? { style: { ...token.style } } : {}),
  })));
}

function readHighlightCache(key: string): HighlightedLine[] | undefined {
  const cached = highlightCache.get(key);
  if (cached === undefined) return undefined;
  highlightCache.delete(key);
  highlightCache.set(key, cached);
  return copyLines(cached);
}

function writeHighlightCache(key: string, lines: HighlightedLine[]): void {
  if (highlightCache.has(key)) highlightCache.delete(key);
  else if (highlightCache.size >= HIGHLIGHT_CACHE_LIMIT) {
    const oldest = highlightCache.keys().next().value;
    if (oldest !== undefined) highlightCache.delete(oldest);
  }
  highlightCache.set(key, copyLines(lines));
}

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

function loadThemes() {
  return Promise.all([
    import("shiki/themes/github-light-default.mjs"),
    import("shiki/themes/github-dark-default.mjs"),
  ]);
}

function loadHighlighter(): Promise<HighlighterCore> {
  highlighter ??= Promise.all([
    import("@shikijs/core"),
    import("shiki/engine/javascript"),
    loadThemes(),
  ]).then(([{ createHighlighterCore }, { createJavaScriptRegexEngine }, [light, dark]]) =>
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

async function ansiCodeLines(source: string): Promise<HighlightedLine[]> {
  const [light, dark] = await loadThemes();
  const ansiStyle = Object.freeze({
    "--shiki-dark": dark.default.colors?.["editor.foreground"] ?? "currentColor",
    "--shiki-light": light.default.colors?.["editor.foreground"] ?? "currentColor",
  });
  return source.replace(/\n$/, "").split(/\r?\n/).map((line) => (line.length > 0 ? [{ content: line, style: ansiStyle }] : []));
}

/**
 * Highlights `code` with Shiki. A language Shiki does not load here gives the plain lines.
 * Shiki stops a line that takes longer than the time limit and colors the rest of it wrong. A pass can only have
 * stopped a line when the pass itself ran longer than the limit, which also happens on a stalled machine, so such a
 * pass runs once more.
 */
export async function highlightCode(code: string, language: string): Promise<HighlightedLine[]> {
  const requested = language.toLowerCase();
  const lang = aliases.get(requested) ?? requested;
  if (lang === "ansi") {
    const source = stripAnsi(code);
    if (source.length > HIGHLIGHT_CACHE_MAX_LENGTH) return ansiCodeLines(source);
    const cacheKey = `ansi\0${source}`;
    const cached = readHighlightCache(cacheKey);
    if (cached !== undefined) return cached;
    const lines = await ansiCodeLines(source);
    writeHighlightCache(cacheKey, lines);
    return lines;
  }
  const load = languages.get(lang);
  if (!load) return plainCodeLines(code, lang);
  const cacheKey = code.length <= HIGHLIGHT_CACHE_MAX_LENGTH ? `${lang}\0${code}` : undefined;
  if (cacheKey !== undefined) {
    const cached = readHighlightCache(cacheKey);
    if (cached !== undefined) return cached;
  }
  const instance = await loadHighlighter();
  if (!instance.getLoadedLanguages().includes(lang)) {
    let pending = loadingLanguages.get(lang);
    if (!pending) {
      pending = load().then((module) => instance.loadLanguage(module.default)).finally(() => {
        loadingLanguages.delete(lang);
      });
      loadingLanguages.set(lang, pending);
    }
    await pending;
  }
  const tokenize = () => instance.codeToTokens(code.replace(/\n$/, ""), {
    defaultColor: false,
    lang,
    themes: { dark: "github-dark-default", light: "github-light-default" },
    tokenizeTimeLimit: TOKENIZE_TIME_LIMIT,
  });
  const startedAt = Date.now();
  let { tokens } = tokenize();
  if (Date.now() - startedAt > TOKENIZE_TIME_LIMIT) ({ tokens } = tokenize());
  const lines = tokens.map((line) => line.map((token) => ({ content: token.content, style: token.htmlStyle })));
  if (cacheKey !== undefined) writeHighlightCache(cacheKey, lines);
  return lines;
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
