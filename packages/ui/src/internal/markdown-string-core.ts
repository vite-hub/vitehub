/**
 * What a renderer of raw Markdown text needs without a framework: the parser plugins in their order, and KaTeX for
 * the math nodes. `markdown-string-renderer.ts` is the Vue renderer that uses it.
 *
 * The preset plugins come from the Comark UI entry of each framework, so the caller makes them with
 * `markdownPresetOptions` and passes them in. KaTeX and its stylesheet load once, on the first math node, and a
 * failed load is tried again on the next one. Nothing here reads `window` or `document`.
 */
import alert from "comark/plugins/alert";
import attributes from "comark/plugins/attributes";
import { createSerializedMarkdownParser } from "comark";
import components from "comark/plugins/components";
import frontmatter from "comark/plugins/frontmatter";
import linkify from "comark/plugins/linkify";
import taskList from "comark/plugins/task-list";
import { rejectHtmlPlugin, type MarkdownDocument, type MarkdownOptions, type MarkdownPlugin } from "./markdown-core.ts";
import { markdownMath } from "./markdown-math.ts";

export type Katex = typeof import("katex").default;

/** The options for `plugins()` of Comark UI: nothing downloads, draws or fetches, and math is ViteHub's own plugin. */
export const markdownPresetOptions = { chips: { download: false }, badge: { download: false }, icon: { fetch: false }, diagrams: { draw: false }, github: { html: false }, math: false } as const;

const defaultPluginsCache = new WeakMap<readonly MarkdownPlugin[], MarkdownPlugin[]>();
const defaultParserCache = new WeakMap<readonly MarkdownPlugin[], MarkdownParse>();

function defaultPluginsFor(preset: readonly MarkdownPlugin[]): MarkdownPlugin[] {
  let cached = defaultPluginsCache.get(preset);
  if (!cached) {
    const builtIn = [frontmatter(), linkify(), alert(), taskList(), components(), attributes(), ...preset, markdownMath];
    cached = [...new Map(builtIn.map(plugin => [plugin.name, plugin])).values()].filter(plugin => plugin.name !== "html");
    defaultPluginsCache.set(preset, cached);
  }
  return cached;
}

/**
 * The parser plugins for one render: the built-in ones, the preset, and math, one per name. A caller's plugin replaces
 * the built-in one of the same name in its place, and a new one goes last.
 */
export function markdownPlugins(preset: readonly MarkdownPlugin[], own: readonly MarkdownPlugin[] | undefined): MarkdownPlugin[] {
  rejectHtmlPlugin(own);
  const base = defaultPluginsFor(preset);
  if (!own?.length) return base;
  const plugins = [...base];
  for (const plugin of own) {
    const index = plugins.findIndex(existing => existing.name === plugin.name);
    if (index >= 0) plugins[index] = plugin;
    else plugins.push(plugin);
  }
  return plugins;
}

export type MarkdownParse = (text: string, options: { streaming: boolean }) => Promise<MarkdownDocument>;

/** The parser of one render: the plugins of `markdownPlugins`, and none of Comark's own defaults. */
export function markdownParser(preset: readonly MarkdownPlugin[], options: MarkdownOptions | undefined, own: readonly MarkdownPlugin[] | undefined): MarkdownParse {
  if (options === undefined && !own?.length) {
    let cached = defaultParserCache.get(preset);
    if (!cached) {
      cached = createSerializedMarkdownParser({ registerDefaultPlugins: false, plugins: defaultPluginsFor(preset) });
      defaultParserCache.set(preset, cached);
    }
    return cached;
  }
  return createSerializedMarkdownParser({ ...options, registerDefaultPlugins: false, plugins: markdownPlugins(preset, own) });
}

export interface MarkdownFeed {
  /** Starts the feed and returns its cleanup. It can start again after it, as React StrictMode does. */
  connect: () => () => void;
  /** Parses `text` and hands the document to the feed's `apply`. */
  feed: (parse: MarkdownParse, text: string, streaming: boolean) => void;
}

/**
 * Parses each text that a stream feeds and shows every result in order, also when a newer text came in while it parsed.
 * A renderer that drops the result of a superseded text shows nothing until a stream that arrives faster than one
 * parse has stopped. A result or an error that is older than the one already shown is dropped, which only happens when the
 * parser changes between two texts.
 */
export function createMarkdownFeed(apply: (document: MarkdownDocument) => void, fail: (error: unknown) => void): MarkdownFeed {
  let issued = 0;
  let shown = 0;
  let session = 0;
  let live = false;
  let inFlight = false;
  let activeParse: MarkdownParse | undefined;
  let pending: { parse: MarkdownParse; text: string; streaming: boolean } | undefined;

  function run(parse: MarkdownParse, text: string, streaming: boolean): void {
    const turn = ++issued;
    const currentSession = session;
    activeParse = parse;
    inFlight = true;
    parse(text.trim(), { streaming }).then((document) => {
      if (live && currentSession === session && turn >= shown) {
        shown = turn;
        apply(document);
      }
    }, (error: unknown) => {
      if (live && currentSession === session && turn >= shown) fail(error);
    }).finally(() => {
      if (currentSession !== session || activeParse !== parse) return;
      if (live && pending) {
        const next = pending;
        pending = undefined;
        run(next.parse, next.text, next.streaming);
      } else {
        inFlight = false;
      }
    });
  }

  return {
    connect() {
      live = true;
      return () => {
        live = false;
        session++;
        inFlight = false;
        activeParse = undefined;
        pending = undefined;
      };
    },
    feed(parse, text, streaming) {
      if (inFlight && parse === activeParse) {
        pending = { parse, text, streaming };
        return;
      }
      pending = undefined;
      run(parse, text, streaming);
    },
  };
}

let katexModule: Promise<Katex> | undefined;
let katexStyles: Promise<void> | undefined;

function loadKatexStyles(): Promise<void> {
  katexStyles ??= import("katex/dist/katex.min.css").then(() => undefined, (error: unknown) => {
    katexStyles = undefined;
    throw error;
  });
  return katexStyles;
}

export function loadKatex(): Promise<Katex> {
  katexModule ??= Promise.all([import("katex"), loadKatexStyles()]).then(([module]) => module.default, (error: unknown) => {
    katexModule = undefined;
    throw error;
  });
  return katexModule;
}

export interface MathView {
  /** A block formula renders in `div` or `pre`, an inline one in `span` or `code`. */
  block: boolean;
  /** The KaTeX markup. Without it, show the source in an element with the class `vh-math-fallback`. */
  html: string | undefined;
}

/** How to show one math node. `katex` is undefined until `loadKatex()` resolves; a formula that KaTeX refuses has no `html`. */
export function mathView(katex: Katex | undefined, content: string, className: string): MathView {
  const block = className.includes("block");
  try {
    return { block, html: katex?.renderToString(content, { displayMode: block, throwOnError: true, trust: false, maxExpand: 1000 }) };
  } catch {
    return { block, html: undefined };
  }
}
