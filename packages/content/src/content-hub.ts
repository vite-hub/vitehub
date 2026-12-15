/* Adapts the Comark hub to the methods and search route exposed by Content. */
import { isRecord } from "@vite-hub/internal/object"
import { contentHub as comarkContentHub } from "comark-content"
import type { ComarkContent, ContentHub as ComarkContentHub, ContentHubOptions, HubMethodsMarker } from "comark-content"
import type { MediaHubMethods } from "comark-content/plugins/media"
import type { SqlQueryHubMethods } from "comark-content/plugins/sql-query"
import type { SqliteFullTextSearchHubMethods } from "comark-content/plugins/sqlite-full-text-search"

type ContentInstance<T extends ComarkContent> = T & HubMethodsMarker<SqliteFullTextSearchHubMethods & SqlQueryHubMethods & MediaHubMethods>

export type ContentHub<T extends readonly ComarkContent[] = readonly ComarkContent[]> = ComarkContentHub<ContentInstance<T[number]>[]>

export function contentHub(instances: ComarkContent[], options: ContentHubOptions): ContentHub<ComarkContent[]> {
  // SAFETY: The configured plugins supply query and media. The adapter supplies search when no plugin does.
  const hub = comarkContentHub(instances, options) as ContentHub<ComarkContent[]>
  if (typeof hub.search === "function") return hub

  hub.search = async () => []
  const handle = hub.handler.bind(hub)
  const basePath = options.basePath ?? "/api/content"
  hub.handler = async (request) => {
    if (request.method === "GET" && isSearchRequest(new URL(request.url).pathname, basePath)) return Response.json([])
    return handle(request)
  }
  return hub
}

function isSearchRequest(pathname: string, basePath: string): boolean {
  const route = `${basePath}/search/`
  if (!pathname.startsWith(route)) return false
  try {
    const payload: unknown = JSON.parse(decodeURIComponent(pathname.slice(route.length)))
    return isRecord(payload) && Object.hasOwn(payload, "query") && typeof payload.query === "string"
  }
  catch {
    return false
  }
}
