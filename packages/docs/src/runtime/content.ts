import { contentSource, defineContent } from "@vite-hub/content"
import agent from "#docs/agent"
import manifest from "#docs/manifest"
import { useRuntimeConfig } from "nitro/runtime-config"
import { docsAgentCopy, docsAgentPages, docsContentSource } from "../agent-copy.ts"
import { docsDocumentOf, docsMarkdown } from "../markdown.ts"
import { docsAppPath, docsManifestPages, docsRawPath } from "../navigation.ts"
import { docsParserOptions } from "./documents.ts"
import { readDocsFile } from "./files.ts"

import type { ContentDocumentsRuntime, ContentMarkdownRuntime, ContentRuntime } from "@vite-hub/content"
import type { DocsMarkdownCopy } from "../agent-copy.ts"
import type { DocsDocument } from "../markdown.ts"
import type { DocsPage } from "../types.ts"

type ContentSource = Extract<NonNullable<Parameters<typeof defineContent>[0]>["sources"], object>[string]

const rawSourceCache = new Map<string, Promise<string | null>>()
const pendingPages = new Map<string, Promise<DocsDocument | null>>()
const parsedPages = new Map<string, DocsDocument>()

function bundledPages(base: string): ContentSource {
  const read = async (key: string) => {
    const cacheKey = `${base}\0${key}`
    const cached = rawSourceCache.get(cacheKey)
    if (cached !== undefined) {
      rawSourceCache.delete(cacheKey)
      return cached
    }
    return await readDocsFile(base, key)
  }
  return {
    keys: async () => docsManifestPages(manifest).filter(page => (page.source ?? "docs") === base).map(page => page.file),
    getItem: async (key: string) => await read(key) ?? "",
    getItemRaw: read,
  }
}

/** The docs Content: its reads, and the agent files of its Source pages. */
export type DocsContent = ContentRuntime & ContentDocumentsRuntime

let content: { runtime: DocsContent, siteUrl: string } | undefined
let rawPages: Map<string, DocsPage> | undefined

function docsRawPage(path: string): DocsPage | undefined {
  rawPages ??= new Map(docsManifestPages(manifest).map(page => [docsRawPath(page.path), page]))
  return rawPages.get(path)
}

function docsSiteUrl(config: { site: { url: string }, appBase: string }): string {
  return `${config.site.url}${config.appBase.replace(/\/+$/, "")}`
}

async function docsPageCopy(page: DocsPage, text: string, siteUrl: string): Promise<DocsMarkdownCopy> {
  const rewritten = await readDocsFile("docs-agent", `${docsContentSource(page)}/${page.file}`)
  return docsAgentCopy(manifest, page, rewritten === null ? text : String(rewritten), siteUrl, agent.report)
}

async function readDocsPageCopy(page: DocsPage): Promise<string | null> {
  const text = await readDocsFile(page.source ?? "docs", page.file)
  if (text === null) return null
  const copy = await docsPageCopy(page, text, docsSiteUrl(useRuntimeConfig().public.docs))
  return `${copy.markdown}${copy.footer}`
}

/** Read an exact manifest URL without listing or parsing the Content Sources. */
export async function readDocsRawCopy(pathname: string): Promise<string | null> {
  const prefix = docsAppPath("/raw/", useRuntimeConfig().public.docs.appBase)
  if (!pathname.startsWith(prefix)) return null
  let rawPath: string
  try {
    rawPath = `/raw/${decodeURIComponent(pathname.slice(prefix.length))}`
  }
  catch (error) {
    if (!(error instanceof URIError)) throw error
    return null
  }
  const page = docsRawPage(rawPath)
  return page ? await readDocsPageCopy(page) : null
}

/** Use the manifest for canonical Docs twins and Content for other page lookups. */
export function docsMarkdownContent(raw = false): ContentMarkdownRuntime {
  const runtime = docsContent()
  const base = useRuntimeConfig().public.docs.appBase.replace(/\/+$/, "")
  const relativePath = (path: string) => base && path.startsWith(`${base}/`) ? path.slice(base.length) : path
  function twin(path: string): DocsPage | undefined {
    const relative = relativePath(path)
    try {
      return docsRawPage(`/raw${decodeURI(relative)}`)
    }
    catch (error) {
      if (!(error instanceof URIError)) throw error
    }
  }
  return {
    seo: runtime.seo,
    async markdown(path, options) {
      if (raw) return await readDocsRawCopy(path)
      const page = twin(path)
      return page ? await readDocsPageCopy(page) : await runtime.markdown(path, options)
    },
    async hasMarkdown(path) {
      const page = twin(path)
      return page ? (await readDocsFile(page.source ?? "docs", page.file)) !== null : await runtime.hasMarkdown(path)
    },
  }
}

function boundedMemoryCache(limit: number) {
  const entries = new Map<string, string>()
  return {
    getItem(key: string): string | null {
      const value = entries.get(key)
      if (value === undefined) return null
      entries.delete(key)
      entries.set(key, value)
      return value
    },
    setItem(key: string, value: string): void {
      entries.delete(key)
      entries.set(key, value)
      if (entries.size <= limit) return
      for (const candidate of entries.keys()) {
        if (!candidate.endsWith(":manifest")) {
          entries.delete(candidate)
          if (entries.size <= limit) break
        }
      }
    },
    removeItem(key: string): void {
      entries.delete(key)
    },
    getKeys(base = ""): string[] {
      const prefix = base ? `${base.replace(/:+$/, "")}:` : ""
      return [...entries.keys()].filter(key => !prefix || key.startsWith(prefix))
    },
  }
}

/**
 * The docs pages as Content, parsed with the site's parser. The first read creates it. Each page has its URL from the
 * manifest, so Content serves the agent files: the `/raw/<page>.md` copies, `llms.txt`, `llms-full.txt`, `sitemap.md`,
 * the sitemap pages, and the MCP server.
 */
export function docsContent(): DocsContent {
  const config = useRuntimeConfig().public.docs
  const siteUrl = docsSiteUrl(config)
  if (content?.siteUrl === siteUrl) return content.runtime
  const pages = docsAgentPages(manifest)
  const assets = new Map(docsManifestPages(manifest).map(page => [docsContentSource(page), page.source ?? "docs"]))
  const sources = Object.fromEntries([...assets].map(([name, base]) => {
    const byKey = pages.get(name) ?? new Map<string, DocsPage>()
    return [name, contentSource(bundledPages(base), {
      url: ({ key }) => key === undefined ? null : byKey.get(key)?.path ?? null,
      label: "Docs",
      seo: ({ key }) => {
        const page = key === undefined ? undefined : byKey.get(key)
        return page && { title: page.sourceTitle, ...page.description ? { description: page.description } : {}, ...page.seo?.index === false ? { noindex: true } : {} }
      },
      markdown: async ({ key, text }): Promise<DocsMarkdownCopy | null> => {
        const page = byKey.get(key)
        return page ? await docsPageCopy(page, text, siteUrl) : null
      },
    })]
  }))
  const runtime = defineContent({
    route: false,
    live: false,
    ...import.meta.prerender ? { cache: { driver: boundedMemoryCache(16) } } : {},
    markdown: docsMarkdown(docsParserOptions),
    sources,
    seo: {
      ...config.site.url ? { site: siteUrl } : {},
      sitemap: true,
      markdown: { prefix: "/raw", pages: config.markdownPages },
      llms: { title: config.site.name, ...config.site.description ? { description: config.site.description } : {}, ...agent.llms },
      mcp: config.mcp ? { name: config.mcp.name } : false,
    },
  })
  content = { runtime, siteUrl }
  parsedPages.clear()
  pendingPages.clear()
  return runtime
}

/** Return an already-parsed or in-flight page document so search can reuse it without re-reading or re-parsing. */
export function getCachedDocsPage(page: Pick<DocsPage, "file" | "source">): DocsDocument | Promise<DocsDocument | null> | undefined {
  const key = `${docsContentSource(page)}/${page.file}`
  return parsedPages.get(key) ?? pendingPages.get(key)
}

/** Read raw Markdown for search indexing and hand it off to `bundledPages` on the first subsequent full page load. */
export async function readDocsPageSource(page: Pick<DocsPage, "file" | "source">): Promise<string | null> {
  const base = page.source ?? "docs"
  const cacheKey = `${base}\0${page.file}`
  const cached = rawSourceCache.get(cacheKey)
  if (cached !== undefined) return cached
  const load = readDocsFile(base, page.file)
  if (import.meta.dev || import.meta.prerender) return load
  rawSourceCache.set(cacheKey, load)
  let markdown: string | null = null
  try {
    markdown = await load
    return markdown
  }
  finally {
    if (markdown === null && rawSourceCache.get(cacheKey) === load) rawSourceCache.delete(cacheKey)
  }
}

/**
 * The parsed body of a page through `content.get()`, or null when its file is gone. The page route and search both read
 * here, so a page parses once per server. Development parses on each read.
 */
export async function readDocsPage(page: Pick<DocsPage, "file" | "source">): Promise<DocsDocument | null> {
  const key = `${docsContentSource(page)}/${page.file}`
  if (!import.meta.dev) {
    const cached = parsedPages.get(key)
    if (cached) return cached
    const inFlight = pendingPages.get(key)
    if (inFlight) return await inFlight
  }
  const load = (async () => {
    const document = await docsContent().get(key, { fresh: import.meta.dev })
    const result = document ? docsDocumentOf(document) : null
    if (result && !import.meta.dev && !import.meta.prerender) parsedPages.set(key, result)
    return result
  })()
  if (!import.meta.dev) pendingPages.set(key, load)
  try {
    return await load
  }
  finally {
    if (pendingPages.get(key) === load) pendingPages.delete(key)
  }
}
