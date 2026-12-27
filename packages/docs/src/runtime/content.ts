import { contentSource, defineContent } from "@vite-hub/content"
import manifest from "#docs/manifest"
import { useRuntimeConfig } from "nitro/runtime-config"
import { docsAgentPages, docsContentSource } from "../agent-copy.ts"
import { docsDocumentOf, docsMarkdown } from "../markdown.ts"
import { docsManifestPages } from "../navigation.ts"
import { docsParserOptions } from "./documents.ts"
import { readDocsFile } from "./files.ts"
import { docsMarkdownContent, docsPageCopy, docsSeo, docsSiteUrl, readDocsRawCopy } from "./markdown-content.ts"

import type { ContentDocumentsRuntime, ContentRuntime } from "@vite-hub/content"
import type { DocsMarkdownCopy } from "../agent-copy.ts"
import type { DocsDocument } from "../markdown.ts"
import type { DocsPage } from "../types.ts"

export { docsMarkdownContent, readDocsRawCopy }

type ContentSource = Extract<NonNullable<Parameters<typeof defineContent>[0]>["sources"], object>[string]

function bundledPages(base: string): ContentSource {
  const read = (key: string) => readDocsFile(base, key)
  return {
    keys: async () => docsManifestPages(manifest).filter(page => (page.source ?? "docs") === base).map(page => page.file),
    getItem: async (key: string) => await read(key) ?? "",
    getItemRaw: read,
  }
}

/** The docs Content: its reads, and the agent files of its Source pages. */
export type DocsContent = ContentRuntime & ContentDocumentsRuntime

let content: { runtime: DocsContent, siteUrl: string } | undefined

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
    seo: docsSeo(config, siteUrl),
  })
  content = { runtime, siteUrl }
  return runtime
}

/**
 * The parsed body of a page through `content.get()`, or null when its file is gone. The page route and search both read
 * here, so a page parses once per server. Development parses on each read.
 */
export async function readDocsPage(page: Pick<DocsPage, "file" | "source">): Promise<DocsDocument | null> {
  const document = await docsContent().get(`${docsContentSource(page)}/${page.file}`, { fresh: import.meta.dev })
  return document ? docsDocumentOf(document) : null
}
