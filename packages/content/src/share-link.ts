import { contentPageToolId, viteHubPageToolsQuery } from "@vite-hub/internal/runtime/page-tools-shared"

import { contentPreviewFrameParameter, contentPreviewPublishedParameter } from "./preview-parameters.ts"

/**
 * The share link of a document: its page URL with `?vitehub=content`. The Content tool of the page pill opens the draft
 * view for a person who signs in to the Console and may read the draft. The link has no token and does not expire.
 * A path gets `origin`. `undefined` when the page URL is not an `http:` or `https:` URL.
 */
export function contentDraftShareUrl(url: string, origin?: string): string | undefined {
  if (!URL.canParse(url, origin)) return
  const page = new URL(url, origin)
  if (page.protocol !== "http:" && page.protocol !== "https:") return
  page.searchParams.delete(contentPreviewFrameParameter)
  page.searchParams.delete(contentPreviewPublishedParameter)
  page.searchParams.set(viteHubPageToolsQuery, contentPageToolId)
  return page.href
}
