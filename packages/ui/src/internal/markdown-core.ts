/**
 * What every Markdown renderer decides before it renders, without a framework: which component draws each tag, and
 * that no plugin turns raw HTML on. `markdown-renderer.ts` is the Vue renderer that uses it, and a React or Svelte
 * renderer can use it the same way.
 *
 * This module stays small, because the renderer loads it with the first document. What only raw Markdown text needs
 * (the parser plugins and KaTeX) is in `markdown-string-core.ts`, which a renderer loads on demand.
 */
import type { MarkdownDocument as ComarkDocument, Node, NodeTransform, ParserOptions } from "comark";
import { pascalCase } from "comark/utils";
import { uiErrorDiagnostics } from "../error-diagnostics.ts";

export type MarkdownPlugin = NonNullable<ParserOptions["plugins"]>[number];
export type MarkdownDocument = ComarkDocument | { nodes: ComarkDocument["nodes"] };
export type MarkdownValue = string | MarkdownDocument;
export type MarkdownOptions = Omit<ParserOptions, "plugins">;
export type MarkdownNode = Node;
export type MarkdownNodeTransform = NodeTransform;

/** Markdown does not render raw HTML, so a caller's plugin named `html` is an error and not a silent no-op. */
export function rejectHtmlPlugin(plugins: readonly MarkdownPlugin[] | undefined): void {
  if (plugins?.some(plugin => plugin.name === "html")) {
    throw uiErrorDiagnostics.UI_R0002({ message: "Markdown does not render raw HTML, so it does not take a plugin named `html`. Remove it from `plugins`." });
  }
}

/**
 * The component map for a document: `base` (the lazy block renderers and the renderer's own parts) with the caller's
 * components on top. A caller's `pre` also replaces the built-in `ProsePre`, under the name that Comark looks up first.
 */
export function resolveMarkdownComponents<Component>(base: Record<string, Component>, own: Record<string, Component> | undefined): Record<string, Component> {
  const resolved = { ...base, ...own };
  for (const [name, component] of Object.entries(own ?? {})) {
    const tag = pascalCase(name);
    delete resolved[`Prose${tag}`];
    resolved[tag] = component;
  }
  return resolved;
}
