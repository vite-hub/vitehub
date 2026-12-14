import { contentHub as comarkContentHub } from "comark-content"
import type { ComarkContent, ContentHub as ComarkContentHub, ContentHubOptions, HubMethodsMarker } from "comark-content"
import type { MediaHubMethods } from "comark-content/plugins/media"
import type { SqlQueryHubMethods } from "comark-content/plugins/sql-query"
import type { SqliteFullTextSearchHubMethods } from "comark-content/plugins/sqlite-full-text-search"

type ContentInstance<T extends ComarkContent> = T & HubMethodsMarker<SqliteFullTextSearchHubMethods & SqlQueryHubMethods & MediaHubMethods>

export type ContentHub<T extends readonly ComarkContent[] = readonly ComarkContent[]> = ComarkContentHub<ContentInstance<T[number]>[]>

export function contentHub(instances: ComarkContent[], options: ContentHubOptions): ContentHub<ComarkContent[]> {
  // SAFETY: Comark Content types hub methods from the plugins of each instance. The app config picks the plugins, so this type lists the search, query, and media methods that the Content runtime exposes.
  return comarkContentHub(instances, options) as ContentHub<ComarkContent[]>
}
