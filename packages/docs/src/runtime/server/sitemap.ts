import { mergeSitemapUrls, renderSitemap } from "@vite-hub/internal/sitemap"
import { defineHandler } from "nitro/h3"
import { useRuntimeConfig } from "nitro/runtime-config"

import type { EventHandler, EventHandlerRequest } from "nitro/h3"
import { docsCanonicalUrl } from "../../navigation.ts"
import { docsContent } from "../content.ts"
import { createBoundedAsyncCache } from "../response-cache.ts"

/** The indexed pages from Content and the `sitemap` paths of the options, sorted by URL, as their canonical links name them. */
export function createSitemapHandler(cacheable: boolean = !import.meta.dev && !import.meta.prerender, maxEntries = 8): EventHandler<EventHandlerRequest, Promise<string>> {
  const cache = createBoundedAsyncCache<string>(maxEntries)
  return defineHandler(async (event) => {
    const { site, sitemap, appBase } = useRuntimeConfig().public.docs
    const origin = site.url || event.url.origin
    const mounted = `${origin}${appBase.replace(/\/+$/, "")}`
    const render = async () => {
      const entries = (await docsContent().sitemap({ site: mounted })).map(entry => ({ ...entry, loc: docsCanonicalUrl(origin, entry.loc.slice(mounted.length), appBase) }))
      const extra = sitemap.map(path => ({ loc: docsCanonicalUrl(origin, path, appBase) }))
      return renderSitemap(mergeSitemapUrls(entries, extra))
    }
    event.res.headers.set("content-type", "application/xml; charset=utf-8")
    if (!cacheable) return await render()
    return await cache.get(`${mounted}\0${event.url.pathname}`, render)
  })
}

const handler: EventHandler<EventHandlerRequest, Promise<string>> = createSitemapHandler()

export default handler
