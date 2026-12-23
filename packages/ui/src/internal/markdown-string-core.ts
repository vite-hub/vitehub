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
import components from "comark/plugins/components";
import frontmatter from "comark/plugins/frontmatter";
import linkify from "comark/plugins/linkify";
import taskList from "comark/plugins/task-list";
import { rejectHtmlPlugin, type MarkdownPlugin } from "./markdown-core.ts";
import { markdownMath } from "./markdown-math.ts";

export type Katex = typeof import("katex").default;

/** The options for `plugins()` of Comark UI: nothing downloads, draws or fetches, and math is ViteHub's own plugin. */
export const markdownPresetOptions = { chips: { download: false }, badge: { download: false }, icon: { fetch: false }, diagrams: { draw: false }, github: { html: false }, math: false } as const;

/**
 * The parser plugins for one render: the built-in ones, the preset, and math, one per name. A caller's plugin replaces
 * the built-in one of the same name in its place, and a new one goes last.
 */
export function markdownPlugins(preset: readonly MarkdownPlugin[], own: readonly MarkdownPlugin[] | undefined): MarkdownPlugin[] {
  rejectHtmlPlugin(own);
  const builtIn = [frontmatter(), linkify(), alert(), taskList(), components(), attributes(), ...preset, markdownMath];
  const plugins = [...new Map(builtIn.map(plugin => [plugin.name, plugin])).values()];
  for (const plugin of own ?? []) {
    const index = plugins.findIndex(existing => existing.name === plugin.name);
    if (index >= 0) plugins[index] = plugin;
    else plugins.push(plugin);
  }
  return plugins.filter(plugin => plugin.name !== "html");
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
  if (!katex) return { block, html: undefined };
  try {
    return { block, html: katex.renderToString(content, { displayMode: block, throwOnError: true, trust: false, maxExpand: 1000 }) };
  } catch {
    return { block, html: undefined };
  }
}
