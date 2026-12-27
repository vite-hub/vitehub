import examples from "#docs/example-sources"
import imageSizes from "#docs/image-sizes"
import parser, { githubRepo } from "#docs/parser"
import { defu } from "defu"
import { createDocsParser, createDocsSearchParser, docsImageSizes } from "../markdown.ts"
import type { DocsDocument, DocsParserOptions } from "../markdown.ts"

const references = githubRepo ? { github: { references: { repo: githubRepo } } } : {}
/**
 * The one parser configuration of the site. The runtime Content of the page route and search, drafts, and credits parse
 * with it. The images of the app's `public/` folder get their size after the site's own plugins.
 */
export const docsParserOptions: DocsParserOptions = {
  exampleSources: examples,
  ...parser,
  comarkUi: defu(parser.comarkUi, references),
  plugins: [...parser.plugins ?? [], docsImageSizes(imageSizes)],
}
export const parseDocsDocument = createDocsParser(docsParserOptions)
let searchParser: ((markdown: string) => Promise<DocsDocument>) | undefined
export const parseDocsSearchDocument = (markdown: string): Promise<DocsDocument> =>
  (searchParser ??= parser.plugins?.length ? parseDocsDocument : createDocsSearchParser({ ...docsParserOptions, plugins: [] }))(markdown)
