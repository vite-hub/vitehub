import { contentPreviewErrorName, contentPreviewFrameParameter, contentPreviewPublishedParameter, parseContentField } from "@vite-hub/content/client"
import { viteHubPageToolsQuery } from "@vite-hub/internal/runtime/page-tools-shared"

import { contentPageToolId } from "../../../page/content-tool-id.ts"

/**
 * The side browser of the document editor. The site renders the page of a document with its own routes: a draft view
 * posts a form with a token signed for that document and the version of it on screen to the page URL, and the
 * published view loads the page with `?vitehub-content-published`, so it reads what guests see even when the browser
 * has a whole-site preview cookie. The rest of the page reads published content. The frame is on the Console origin,
 * so the editor reads the rendered page directly and never needs messages from it.
 */

/** What the side browser shows: the draft on screen, or the page that guests see. */
export type ConsolePreviewView = "draft" | "published"
export type ConsolePreviewViewport = "desktop" | "mobile"

/** A document that the frame renders in place of its stored draft. */
export interface ConsolePreviewDocument {
  collection: string
  id: string
  data: Record<string, unknown>
  body?: string
}

/** The narrowest preview, in pixels, and the narrowest editor next to it. */
export const consolePreviewMinWidth = 320
export const consoleEditorMinWidth = 420
/** The phone viewport of the preview. */
export const consolePreviewMobileWidth = 390

/** The page URL of a document on this origin, or undefined when the page is elsewhere or has no URL. */
export function consolePreviewUrl(url: string | undefined, origin: string): URL | undefined {
  if (!url) return
  try {
    const parsed = new URL(url, origin)
    return parsed.origin === origin && (parsed.protocol === "http:" || parsed.protocol === "https:") ? parsed : undefined
  }
  catch {
    return undefined
  }
}

/**
 * The pull request preview link of a publish for one document, as a URL that this Console can open. Content returns a
 * path when the app has no `seo.site`, and a path needs the app origin, so a Console on another origin gets undefined.
 */
export function consolePublishPreviewUrl(previews: ReadonlyArray<{ id: string, url: string }> | undefined, id: string | undefined, origin: string | undefined): string | undefined {
  const preview = previews?.find(entry => entry.id === id) ?? previews?.[0]
  if (!preview || !URL.canParse(preview.url, origin)) return
  const url = new URL(preview.url, origin)
  return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined
}

/** The form action of a draft view: the page URL with the preview parameter. The parameter alone grants nothing. */
export function consolePreviewFormAction(url: URL, parameter: string): string {
  const action = new URL(url)
  action.searchParams.set(parameter, "")
  return action.href
}

/** The page URL of the published view. The parameter makes the request read `published` and grants nothing. */
export function consolePreviewPublishedUrl(url: URL): string {
  const published = new URL(url)
  published.searchParams.set(contentPreviewPublishedParameter, "")
  return published.href
}

/**
 * The share link of a document: its page URL with `?vitehub=content`. The Content tool of the page pill opens the draft
 * view for a person who signs in to the Console and may read the draft. The link has no token and does not expire.
 * A path gets `origin`. `undefined` when the page URL is not an `http:` or `https:` URL.
 */
export function consoleDraftShareUrl(url: string, origin?: string): string | undefined {
  if (!URL.canParse(url, origin)) return
  const page = new URL(url, origin)
  if (page.protocol !== "http:" && page.protocol !== "https:") return
  page.searchParams.delete(contentPreviewFrameParameter)
  page.searchParams.delete(contentPreviewPublishedParameter)
  page.searchParams.set(viteHubPageToolsQuery, contentPageToolId)
  return page.href
}

/** The address of a page in the frame, without the parameters of the draft and published views. */
export function consolePreviewAddress(location: { pathname: string, search: string }): string {
  const search = new URLSearchParams(location.search)
  search.delete(contentPreviewFrameParameter)
  search.delete(contentPreviewPublishedParameter)
  const query = search.toString()
  return query ? `${location.pathname}?${query}` : location.pathname
}

/**
 * The message of the page a draft view gets when the site cannot show the document in it, such as an expired token or
 * a redirect to another site. Undefined for a page of the site.
 */
export function consolePreviewError(page: { querySelector(selector: string): { getAttribute(name: string): string | null } | null }): string | undefined {
  return page.querySelector(`meta[name="${contentPreviewErrorName}"]`)?.getAttribute("content") ?? undefined
}

/** The form field value of a draft view: the token of one document and the version of it on screen. */
export function consolePreviewFormValue(token: string, document: ConsolePreviewDocument): string {
  return JSON.stringify({ token, document })
}

/**
 * The top-level field that an element of the rendered page shows, from its `contentField()` attribute, when it
 * belongs to the document in the editor. A nested path, such as `author.name`, selects its top-level field.
 */
export function consolePreviewField(value: string | null, collection: { name: string, kind: "documents" | "singleton" }, id: string): { field: string, nested: boolean } | undefined {
  if (value === null) return
  const address = parseContentField(value)
  if (!address || address.collection !== collection.name) return
  if (collection.kind === "documents" ? address.id !== id : address.id !== undefined && address.id !== id) return
  const [field] = address.field.split(".")
  return { field: field!, nested: address.field.includes(".") }
}

/** Clamps the preview width so both the preview and the editor keep their minimum widths. */
export function consolePreviewWidth(width: number, total: number): number {
  const maximum = Math.max(consolePreviewMinWidth, total - consoleEditorMinWidth)
  return Math.round(Math.min(Math.max(width, consolePreviewMinWidth), maximum))
}

/** One version of a document: its fields and its Markdown body. */
export interface ConsoleLocalVersion {
  body: string
  data: Record<string, unknown>
}

/**
 * Local-only edits of one document in one tab. They never save, autosave, or join the live room. `base` is the draft
 * digest they started from, so applying them refuses to overwrite a newer shared draft.
 */
export interface ConsoleLocalDraft {
  base: string | null
  start: ConsoleLocalVersion
  version: ConsoleLocalVersion
}

function localKey(collection: string, id: string): string {
  return `vitehub:console:local:${collection}/${id}`
}

function isVersion(value: unknown): value is ConsoleLocalVersion {
  if (!(value instanceof Object) || Array.isArray(value)) return false
  const body: unknown = Reflect.get(value, "body")
  const data: unknown = Reflect.get(value, "data")
  return String(body) === body && data instanceof Object && !Array.isArray(data)
}

/** Reads the local-only edits of a document in this tab. Anything that is not a local draft reads as none. */
export function readConsoleLocalDraft(storage: Pick<Storage, "getItem">, collection: string, id: string): ConsoleLocalDraft | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(storage.getItem(localKey(collection, id)) ?? "null")
  }
  catch {
    return
  }
  if (!(parsed instanceof Object) || Array.isArray(parsed)) return
  const base: unknown = Reflect.get(parsed, "base")
  const start: unknown = Reflect.get(parsed, "start")
  const version: unknown = Reflect.get(parsed, "version")
  if ((base !== null && String(base) !== base) || !isVersion(start) || !isVersion(version)) return
  return { base, start, version }
}

/** Keeps the local-only edits of a document in this tab, so a reload keeps them. Returns false when storage is full or off. */
export function writeConsoleLocalDraft(storage: Pick<Storage, "setItem">, collection: string, id: string, draft: ConsoleLocalDraft): boolean {
  try {
    storage.setItem(localKey(collection, id), JSON.stringify(draft))
    return true
  }
  catch {
    return false
  }
}

export function clearConsoleLocalDraft(storage: Pick<Storage, "removeItem">, collection: string, id: string): void {
  try {
    storage.removeItem(localKey(collection, id))
  }
  catch {
    // Storage that is off holds nothing to clear.
  }
}
