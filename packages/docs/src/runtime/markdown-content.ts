import agent from "#docs/agent"
import manifest from "#docs/manifest"
import { useRuntimeConfig } from "nitro/runtime-config"

import { docsAgentCopy, docsContentSource } from "../agent-copy.ts"
import { docsAppPath, docsManifestPages, docsRawPath } from "../navigation.ts"
import { docsFileExists, readDocsFile } from "./files.ts"

import type { ContentMarkdownRuntime, DefineContentSeoOptions } from "@vite-hub/content"
import type { DocsMarkdownCopy } from "../agent-copy.ts"
import type { DocsPage } from "../types.ts"

interface DocsPageIndex {
  root: DocsPage | null
  rootPath: string | null
  sectionsLength: number
  sectionPages: readonly (readonly DocsPage[])[]
  sectionLengths: readonly number[]
  pages: readonly DocsPage[]
  pagesLength: number
  raw: Map<string, DocsPage>
  normalized: Map<string, DocsPage>
}

let pageIndex: DocsPageIndex | undefined

function decodePath(path: string): string {
  try {
    return decodeURI(path)
  }
  catch {
    return path
  }
}

function normalizedPageKey(path: string): string {
  let pathname = path.split(/[?#]/, 1)[0]!
  if (!pathname.startsWith("/")) pathname = `/${pathname}`
  if (pathname.endsWith(".md")) pathname = pathname === "/index.md" ? "/" : pathname.slice(0, -3)
  return (decodePath(pathname).replace(/\/+$/, "") || "/").toLowerCase()
}

function markdownCopyKey(path: string): string | undefined {
  let pathname = path.split(/[?#]/, 1)[0]!
  if (!pathname.endsWith(".md")) return undefined
  if (pathname.startsWith("/raw/")) pathname = pathname.slice("/raw".length)
  return normalizedPageKey(pathname === "/index.md" ? "/" : pathname.slice(0, -3))
}

function isPageIndexValid(cached: DocsPageIndex): boolean {
  if (
    cached.root !== manifest.root
    || cached.rootPath !== (manifest.root?.path ?? null)
    || cached.sectionsLength !== manifest.sections.length
    || cached.pages !== manifest.pages
    || cached.pagesLength !== manifest.pages.length
  ) return false
  for (let i = 0; i < cached.sectionsLength; i++) {
    const pages = manifest.sections[i]!.pages
    if (pages !== cached.sectionPages[i] || pages.length !== cached.sectionLengths[i]) return false
  }
  return true
}

function docsPageIndex(): DocsPageIndex {
  if (pageIndex && isPageIndexValid(pageIndex)) return pageIndex
  const raw = new Map<string, DocsPage>()
  const normalized = new Map<string, DocsPage>()
  for (const page of docsManifestPages(manifest)) {
    raw.set(docsRawPath(page.path), page)
    const key = normalizedPageKey(page.path)
    if (!normalized.has(key)) normalized.set(key, page)
  }
  pageIndex = {
    root: manifest.root,
    rootPath: manifest.root?.path ?? null,
    sectionsLength: manifest.sections.length,
    sectionPages: manifest.sections.map(section => section.pages),
    sectionLengths: manifest.sections.map(section => section.pages.length),
    pages: manifest.pages,
    pagesLength: manifest.pages.length,
    raw,
    normalized,
  }
  return pageIndex
}

export function docsSiteUrl(config: { site: { url: string }, appBase: string }): string {
  return `${config.site.url}${config.appBase.replace(/\/+$/, "")}`
}

export function docsSeo(config: ReturnType<typeof useRuntimeConfig>["public"]["docs"], siteUrl: string): DefineContentSeoOptions {
  return {
    ...config.site.url ? { site: siteUrl } : {},
    sitemap: true,
    markdown: { prefix: "/raw", pages: config.markdownPages },
    llms: { title: config.site.name, ...config.site.description ? { description: config.site.description } : {}, ...agent.llms },
    mcp: config.mcp ? { name: config.mcp.name } : false,
  }
}

export async function docsPageCopy(page: DocsPage, text: string, siteUrl: string): Promise<DocsMarkdownCopy> {
  const rewritten = await readDocsFile("docs-agent", `${docsContentSource(page)}/${page.file}`)
  return docsAgentCopy(manifest, page, rewritten === null ? text : String(rewritten), siteUrl, agent.report)
}

async function readDocsPageCopy(page: DocsPage): Promise<string | null> {
  const text = await readDocsFile(page.source ?? "docs", page.file)
  if (text === null) return null
  const copy = await docsPageCopy(page, text, docsSiteUrl(useRuntimeConfig().public.docs))
  return `${copy.markdown}${copy.footer}`
}

function docsRawPathPage(pathname: string): DocsPage | undefined {
  const prefix = docsAppPath("/raw/", useRuntimeConfig().public.docs.appBase)
  if (!pathname.startsWith(prefix)) return undefined
  let rawPath: string
  try {
    rawPath = `/raw/${decodeURIComponent(pathname.slice(prefix.length))}`
  }
  catch (error) {
    if (!(error instanceof URIError)) throw error
    return undefined
  }
  return docsPageIndex().raw.get(rawPath)
}

/** Read an exact manifest URL without listing or parsing the Content Sources. */
export async function readDocsRawCopy(pathname: string): Promise<string | null> {
  const page = docsRawPathPage(pathname)
  return page ? await readDocsPageCopy(page) : null
}

/** Use the manifest for Docs Markdown lookups without initializing Content or Shiki. */
export function docsMarkdownContent(raw = false): ContentMarkdownRuntime {
  const config = useRuntimeConfig().public.docs
  const siteUrl = docsSiteUrl(config)
  const base = config.appBase.replace(/\/+$/, "")
  const relativePath = (path: string) => base && path.startsWith(`${base}/`) ? path.slice(base.length) : path
  function resolvePage(path: string): DocsPage | undefined {
    const relative = relativePath(path)
    const index = docsPageIndex()
    try {
      const exact = index.raw.get(`/raw${decodeURI(relative)}`)
      if (exact) return exact
    }
    catch (error) {
      if (!(error instanceof URIError)) throw error
    }
    const key = markdownCopyKey(relative)
    return key === undefined ? undefined : index.normalized.get(key)
  }
  return {
    seo: docsSeo(config, siteUrl),
    async markdown(path) {
      if (raw) return await readDocsRawCopy(path)
      const page = resolvePage(path)
      return page ? await readDocsPageCopy(page) : null
    },
    async hasMarkdown(path) {
      const page = raw ? docsRawPathPage(path) : resolvePage(path)
      return page ? await docsFileExists(page.source ?? "docs", page.file) : false
    },
  }
}
