import { renderHtmlFromDocument } from "@comark/html"
import security from "comark/plugins/security"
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

/** Options of `renderContentHtml()`: the Comark renderer options, and `sanitize`. */
export interface ContentHtmlOptions extends RendererOptions {
  /**
   * Removes what can run script from the document before it renders: `script`, `style`, `iframe`, `object`, `embed`
   * and other active elements, `on*` event handler attributes, and `javascript:`, `vbscript:` and non-image `data:` URLs.
   * Defaults to `true`, so the HTML is safe for `v-html` and `innerHTML` when authors are not trusted. Renderers in
   * `components` and `transformNode` are app code and are not sanitized. Set `false` only for documents that you trust.
   */
  sanitize?: boolean
}

const scriptOrDocumentTags = ["script", "style", "iframe", "frame", "frameset", "object", "embed", "applet", "base", "link", "meta", "noscript", "template", "animate", "set"]
const sanitizer = security({ blockedTags: scriptOrDocumentTags })
const sanitized = new WeakMap<MarkdownDocument["nodes"], Promise<MarkdownDocument["nodes"]>>()

function sanitizeNodesOnce(nodes: MarkdownDocument["nodes"]): Promise<MarkdownDocument["nodes"]> {
  let pending = sanitized.get(nodes)
  if (!pending) {
    pending = (async () => {
      const tree: MarkdownDocument = { nodes: structuredClone(nodes), frontmatter: {}, meta: {} }
      await sanitizer.post?.({ tree } as never)
      return tree.nodes
    })()
    sanitized.set(nodes, pending)
  }
  return pending
}

function hasNodes(document: { nodes?: MarkdownDocument["nodes"] }): document is Pick<MarkdownDocument, "nodes"> {
  return document.nodes !== undefined
}

/**
 * Render a parsed Content document, such as one from `content.get(path)` or `content.collection(name).get(id)`, to HTML
 * without a framework. It draws the Comark UI components that Content parses, such as math formulas. `components` adds
 * or replaces renderers by tag. A document without `nodes`, such as a `list()` item, throws `CONTENT_RENDER_NODES_MISSING`.
 * The output is sanitized unless `sanitize: false`, so it is safe for `v-html` with Markdown from untrusted authors.
 */
export async function renderContentHtml(document: { nodes?: MarkdownDocument["nodes"] }, options: ContentHtmlOptions = {}): Promise<string> {
  if (!hasNodes(document)) throw contentErrorDiagnostics.CONTENT_RENDER_NODES_MISSING()
  presetComponents ??= comarkUi(contentMarkdownPreset).components
  const { sanitize = true, ...rendererOptions } = options
  const nodes = sanitize ? await sanitizeNodesOnce(document.nodes) : document.nodes
  return await renderHtmlFromDocument({ ...document, nodes }, { ...rendererOptions, components: { ...presetComponents, ...rendererOptions.components } })
}
