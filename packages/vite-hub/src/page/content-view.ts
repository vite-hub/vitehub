import { contentPreviewFrameParameter, contentPreviewPublishedParameter } from "@vite-hub/content/client"
import { viteHubPageToolsQuery } from "@vite-hub/internal/runtime/page-tools-shared"
import { hostedConsoleUrl } from "@vite-hub/runtime"

import { consoleDocumentPath } from "./console-link.ts"
import { contentPageToolId } from "./content-tool-id.ts"

/** What a page shows: the stored draft of its document, or the published version that guests see. */
export type ContentPageView = "draft" | "published"

/** The view of a page address. The Console posts the draft to the page URL with `?vitehub-content-preview`. */
export function contentPageView(search: string): ContentPageView {
  return new URLSearchParams(search).has(contentPreviewFrameParameter) ? "draft" : "published"
}

/** Whether the address asks for the published view with `?vitehub-content-published`. */
export function asksForPublished(search: string): boolean {
  return new URLSearchParams(search).has(contentPreviewPublishedParameter)
}

/** The published view of a page: its URL without the draft parameter, with `?vitehub-content-published` and the tool open. */
export function contentPublishedUrl(href: string): string {
  const url = new URL(href)
  url.searchParams.delete(contentPreviewFrameParameter)
  url.searchParams.set(contentPreviewPublishedParameter, "")
  url.searchParams.set(viteHubPageToolsQuery, contentPageToolId)
  return url.href
}

/**
 * The Console URL that opens the draft view of the document that a page shows, such as
 * `https://console.vitehub.dev/open?project=…&path=/content/posts/hello?draft`. The Console signs the person in, checks
 * their `read-draft` access, and sends the browser back to the page with the draft. `undefined` when the page shows no
 * single document, or the Console cannot open the page origin.
 */
export function contentDraftUrl(origin: string, base: string, fields: readonly string[], consoleOrigin?: string): string | undefined {
  const path = consoleDocumentPath(fields, { requireSingle: true })
  if (path === "/") return undefined
  try {
    return hostedConsoleUrl(`${origin}${base}`, `${path}?draft`, consoleOrigin)
  }
  catch {
    return undefined
  }
}
