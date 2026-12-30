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
let docsParser: ReturnType<typeof createDocsParser> | undefined
export const parseDocsDocument = (markdown: string) => (docsParser ??= createDocsParser(docsParserOptions))(markdown)
export const searchUsesPageParser = Boolean(parser.plugins?.length)
let searchParser: ((markdown: string) => Promise<DocsDocument>) | undefined
export const parseDocsSearchDocument = (markdown: string): Promise<DocsDocument> =>
  (searchParser ??= searchUsesPageParser ? parseDocsDocument : createDocsSearchParser({ ...docsParserOptions, plugins: [] }))(markdown)
