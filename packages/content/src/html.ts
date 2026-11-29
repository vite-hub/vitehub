import { renderHtmlFromDocument } from "@comark/html"
import comarkUi from "comark-ui/html"
import { contentErrorDiagnostics } from "./error-diagnostics.ts"
import type { MarkdownDocument, RendererOptions } from "comark"
import type { PresetOptions } from "comark-ui/html"

/**
 * The Comark UI preset options that Content parses Markdown with. The Vue renderer omits the HTML-only `annotate`, `diff`,
 * and `quiz` plugins, so they are off. Frontmatter is the document's data, not its body: the properties box shows only
 * where the author writes `::properties`.
 */
export const contentMarkdownPreset: PresetOptions = { annotate: false, diff: false, quiz: false, properties: { top: false }, chips: { download: false }, badge: { download: false } }

let presetComponents: RendererOptions["components"] | undefined

function hasNodes(document: { nodes?: MarkdownDocument["nodes"] }): document is Pick<MarkdownDocument, "nodes"> {
  return document.nodes !== undefined
}

/**
 * Render a parsed Content document, such as one from `content.get(path)` or `content.collection(name).get(id)`, to HTML
 * without a framework. It draws the Comark UI components that Content parses, such as math formulas. `components` adds
 * or replaces renderers by tag. A document without `nodes`, such as a `list()` item, throws `CONTENT_RENDER_NODES_MISSING`.
 */
export async function renderContentHtml(document: { nodes?: MarkdownDocument["nodes"] }, options: RendererOptions = {}): Promise<string> {
  if (!hasNodes(document)) throw contentErrorDiagnostics.CONTENT_RENDER_NODES_MISSING()
  presetComponents ??= comarkUi(contentMarkdownPreset).components
  return await renderHtmlFromDocument(document, { ...options, components: { ...presetComponents, ...options.components } })
}
