/*
 * The handlers of the SEO routes that ViteHub generates from `defineContent({ seo })`: `/sitemap.xml`, `/rss.xml`,
 * `/robots.txt`, and the llms files. Each one reads through the request runtime, so with `tenants` it serves the
 * tenant of the request.
 */
import { getStandardContext } from "@vite-hub/runtime/internal/h3"

import { contentReadDenied, contentReadResponse } from "./read-gate.ts"
import { renderContentSitemap } from "./sitemap.ts"
import { contentRequestRuntime, serveContentTenant } from "./tenant-request.ts"

import type { ContentDocumentsRuntime, ContentHandler } from "./index.ts"
import type { ContentHandlerOptions, ContentReadAccess } from "./read-gate.ts"
import type { ContentHost } from "./tenant-request.ts"

type SeoRuntime = Pick<ContentDocumentsRuntime, "llms" | "markdown" | "robots" | "rss" | "seo" | "sitemap"> & ContentReadAccess

function deferredWork(request: Request): { options: { waitUntil?: (promise: Promise<unknown>) => void }, cacheControl(): string } {
  const waitUntil = getStandardContext(request).waitUntil
  let deferred = false
  return {
    options: waitUntil
      ? {
          waitUntil: (promise) => {
            deferred = true
            waitUntil(promise)
          },
        }
      : {},
    cacheControl: () => deferred ? "no-store" : "public, max-age=0, must-revalidate",
  }
}

/**
 * Serve `/sitemap.xml` from `content.sitemap()`. URLs use `defineContent({ seo: { site } })`, or the request origin.
 * It asks `authorize` for `read` as `defineContentHandler()` does. ViteHub generates this route when
 * `defineContent({ seo: { sitemap: true } })`; mount it yourself in another server.
 */
export function defineContentSitemapHandler(host: ContentHost<SeoRuntime>, options: ContentHandlerOptions = {}): ContentHandler {
  const content = contentRequestRuntime(host)
  return {
    async fetch(request) {
      return await serveContentTenant(content, request, async () => {
        if (content.seo?.sitemap !== true) return new Response("Not Found", { status: 404 })
        const denied = await contentReadDenied(content, request, options)
        if (denied) return denied
        const site = content.seo.site ?? new URL(request.url).origin
        const later = deferredWork(request)
        const xml = renderContentSitemap(await content.sitemap({ site, ...later.options }))
        return contentReadResponse(content, new Response(xml, { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": later.cacheControl() } }))
      })
    },
  }
}

/**
 * Serve `/rss.xml` from `content.rss()`. Links use `defineContent({ seo: { site } })`, or the request origin. ViteHub
 * generates this route when `defineContent({ seo: { rss: true } })`. It asks `authorize` for `read` as
 * `defineContentHandler()` does.
 */
export function defineContentRssHandler(host: ContentHost<SeoRuntime>, options: ContentHandlerOptions = {}): ContentHandler {
  const content = contentRequestRuntime(host)
  return {
    async fetch(request) {
      return await serveContentTenant(content, request, async () => {
        const rss = content.seo?.rss
        if (rss === undefined || rss === false) return new Response("Not Found", { status: 404 })
        const denied = await contentReadDenied(content, request, options)
        if (denied) return denied
        const later = deferredWork(request)
        const xml = await content.rss({ site: content.seo?.site ?? new URL(request.url).origin, ...later.options })
        return contentReadResponse(content, new Response(xml, { headers: { "content-type": "application/rss+xml; charset=utf-8", "cache-control": later.cacheControl() } }))
      })
    },
  }
}

/**
 * Serve `/robots.txt` from `content.robots()`. It names `/sitemap.xml` when the sitemap is on. ViteHub generates this
 * route when `defineContent({ seo: { robots: true } })`.
 */
export function defineContentRobotsHandler(host: ContentHost<SeoRuntime>): ContentHandler {
  const content = contentRequestRuntime(host)
  return {
    async fetch(request) {
      return await serveContentTenant(content, request, async () => {
        const robots = content.seo?.robots
        if (robots === undefined || robots === false) return new Response("Not Found", { status: 404 })
        return new Response(content.robots({ site: content.seo?.site ?? new URL(request.url).origin }), {
          headers: { "content-type": "text/plain; charset=utf-8" },
        })
      })
    },
  }
}

/**
 * Serve `/llms.txt`, `/llms-full.txt`, `/<locale>/llms-full.txt`, and `/sitemap.md` from `content.llms()`. The last
 * path segment of the request picks the file, and the segment before `llms-full.txt` its locale. It asks `authorize`
 * for `read` as `defineContentHandler()` does, and adds `seo.llms.headers`. ViteHub generates the routes when
 * `defineContent({ seo: { llms: true } })`.
 */
export function defineContentLlmsHandler(host: ContentHost<SeoRuntime>, options: ContentHandlerOptions = {}): ContentHandler {
  const content = contentRequestRuntime(host)
  return {
    async fetch(request) {
      return await serveContentTenant(content, request, async () => {
        const llms = content.seo?.llms
        const url = new URL(request.url)
        const file = (["llms.txt", "llms-full.txt", "sitemap.md"] as const).find(name => url.pathname.endsWith(`/${name}`))
        if (llms === undefined || llms === false || !file) return new Response("Not Found", { status: 404 })
        const denied = await contentReadDenied(content, request, options)
        if (denied) return denied
        const segments = url.pathname.split("/").filter(Boolean)
        const locale = file === "llms-full.txt" && segments.length > 1 ? segments.at(-2) : undefined
        const text = await content.llms({ site: content.seo?.site ?? url.origin, file, ...locale === undefined ? {} : { locale } })
        const headers = new Headers({ "content-type": file === "sitemap.md" ? "text/markdown; charset=utf-8" : "text/plain; charset=utf-8", "cache-control": "public, max-age=0, must-revalidate" })
        for (const [name, value] of Object.entries(typeof llms === "object" ? llms.headers ?? {} : {})) headers.set(name, value)
        return contentReadResponse(content, new Response(request.method === "HEAD" ? null : text, { headers }))
      })
    },
  }
}
