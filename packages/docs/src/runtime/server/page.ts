import { HTTPError, defineHandler, getRouterParam } from "nitro/h3"

import type { EventHandler, EventHandlerRequest } from "nitro/h3"
import { content } from "#docs/content"
import manifest from "#docs/manifest"
import { readDocsPage } from "../content.ts"
import { parseDocsDocument } from "../documents.ts"
import { findDocsPage } from "../../navigation.ts"
import { docsPageResponse } from "../../page.ts"

import type { DocsPageResponse } from "../../page.ts"

const publishedCacheControl = "public, max-age=300, stale-while-revalidate=86400"

/** `/api/_docs/page/docs/kv.json` is the page at `/docs/kv`. The `.json` suffix lets static hosts store every page beside its folder. */
const handler: EventHandler<EventHandlerRequest, Promise<DocsPageResponse>> = defineHandler(async (event) => {
  const path = `/${(getRouterParam(event, "_") ?? "").replace(/\.json$/, "")}`
  if (content && (content.preview.active() || content.preview.frame())) {
    const { docsDraftResponse } = await import("../../draft.ts")
    const draft = await docsDraftResponse(content, manifest, path, parseDocsDocument)
    if (draft) {
      event.res.headers.set("cache-control", "private, no-store")
      return draft
    }
  }
  const found = findDocsPage(manifest, path)
  if (!found) throw HTTPError.status(404, "Page not found")
  const document = await readDocsPage(found.page)
  if (document === null) throw HTTPError.status(404, "Page not found")
  const credits = found.page.credits ? await parseDocsDocument(found.page.credits) : null
  const response = docsPageResponse(manifest, found, document, credits)
  if (!import.meta.dev) event.res.headers.set("cache-control", content?.preview.active() ? "private, no-store" : publishedCacheControl)
  return response
})

export default handler
