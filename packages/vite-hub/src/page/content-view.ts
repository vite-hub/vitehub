import { contentPreviewFrameParameter, contentPreviewPublishedParameter } from "@vite-hub/content/client"
import { contentPageToolId, viteHubPageToolsQuery } from "@vite-hub/internal/runtime/page-tools-shared"
import { hostedConsoleUrl } from "@vite-hub/runtime"

import { consoleDocumentPath, contentDocumentPath } from "./console-link.ts"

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

/** The draft view that the Console opened in this tab: the frame token of the document and the tag of the draft on screen. */
export interface ContentDraftSession {
  token: string
  etag: string
  collection: string
  id: string
  singleton?: true
}

/**
 * The draft session of `contentDraftSessionKey` for the document that a page shows, or `undefined` when it is not valid
 * JSON or names another document.
 */
export function readContentDraftSession(stored: string | null, fields: readonly string[]): ContentDraftSession | undefined {
  if (stored === null) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(stored)
  }
  catch {
    return undefined
  }
  const value = Object(parsed)
  const [token, etag, collection, id, singleton] = ["token", "etag", "collection", "id", "singleton"].map((name): unknown => Reflect.get(value, name))
  if (typeof token !== "string" || typeof etag !== "string" || typeof collection !== "string" || typeof id !== "string") return undefined
  const path = consoleDocumentPath(fields, { requireSingle: true })
  if (path !== contentDocumentPath(collection, id) && !(singleton === true && path === contentDocumentPath(collection))) return undefined
  return { token, etag, collection, id, ...(singleton === true ? { singleton } : {}) }
}

/** What a check of the stored draft found: the same draft, a new one with its tag, an expired token, or no answer. */
export type ContentDraftCheck = { kind: "same" } | { kind: "changed", etag: string } | { kind: "expired" } | { kind: "unknown" }

/**
 * Reads the answer of a frame form with `If-None-Match`: `304` keeps the draft, `204` with another tag signals a
 * new draft, and `403` means the token expired.
 */
export function readContentDraftCheck(status: number, etag: string | null, current: string): ContentDraftCheck {
  if (status === 304) return { kind: "same" }
  if (status === 403) return { kind: "expired" }
  if (status !== 204 || etag === null) return { kind: "unknown" }
  return etag === current ? { kind: "same" } : { kind: "changed", etag }
}
