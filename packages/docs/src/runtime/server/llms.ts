import { defineContentLlmsHandler } from "@vite-hub/content"
import { useRuntimeConfig } from "nitro/runtime-config"

import type { ContentHandler } from "@vite-hub/content"
import { docsContent } from "../content.ts"
import { createBoundedAsyncCache } from "../response-cache.ts"

interface CachedLlmsResponse {
  body: Uint8Array<ArrayBuffer>
  status: number
  headers: [string, string][]
}

/** `/llms.txt`, `/llms-full.txt`, and `/sitemap.md`, from Content. The build prerenders them. */
export function createLlmsHandler(cacheable: boolean = !import.meta.dev && !import.meta.prerender, maxEntries = 8): ContentHandler {
  const cache = createBoundedAsyncCache<CachedLlmsResponse>(maxEntries, entry => entry.status === 200)
  return {
    async fetch(request) {
      if (!cacheable || (request.method !== "GET" && request.method !== "HEAD")) {
        return await defineContentLlmsHandler(docsContent()).fetch(request)
      }
      const config = useRuntimeConfig().public.docs
      const url = new URL(request.url)
      const siteUrl = config.site.url ? `${config.site.url}${config.appBase.replace(/\/+$/, "")}` : url.origin
      const key = `${siteUrl}\0${url.pathname}`
      const cached = await cache.get(key, async () => {
        const readRequest = request.method === "HEAD" ? new Request(request.url, { method: "GET", headers: request.headers }) : request
        const response = await defineContentLlmsHandler(docsContent()).fetch(readRequest)
        return {
          body: new Uint8Array(await response.arrayBuffer()),
          status: response.status,
          headers: [...response.headers.entries()],
        }
      })
      return new Response(request.method === "HEAD" ? null : cached.body, {
        status: cached.status,
        headers: new Headers(cached.headers),
      })
    },
  }
}

const handler: ContentHandler = createLlmsHandler()

export default handler
