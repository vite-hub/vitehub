/**
 * Marks a preview frame request: the search parameter of the page URL and the form field that carries
 * `{ token, document? }` as JSON. The parameter alone grants nothing.
 */
export const contentPreviewFrameParameter = "vitehub-content-preview"

/**
 * The entity tag of the stored draft of a document, such as `W/"sha256-…"`, from its draft digest. A preview frame
 * response has it as `ETag`, and a frame form with `If-None-Match` of the same tag gets `304` without the page.
 */
export function contentDraftTag(digest: string | null): string {
  return `W/"${digest ?? "none"}"`
}

/**
 * The draft digest that `contentDraftTag()` takes for one document. In a collection with `locales` it joins the draft
 * digest of each locale, so a save in a translation changes the tag of the document.
 */
export async function contentDraftDigest(
  collection: { readonly locales?: readonly string[], status: (id: string, options?: { locale?: string }) => Promise<{ draft: string | null } | null> },
  id: string,
): Promise<string | null> {
  if (!collection.locales) return (await collection.status(id))?.draft ?? null
  const digests = await Promise.all(collection.locales.map(async locale => (await collection.status(id, { locale }))?.draft ?? null))
  return digests.some(digest => digest !== null) ? digests.map(digest => digest ?? "none").join(".") : null
}

/**
 * Marks a request that reads `published` only, such as the Published view of the Console side browser: a page URL with
 * `?vitehub-content-published`, or a request whose same-origin `Referer` has it. A preview cookie on that request does
 * not change its reads. The parameter only takes draft access away, so it needs no token.
 */
export const contentPreviewPublishedParameter = "vitehub-content-published"

/**
 * The `<meta>` name of the page a preview frame gets when it cannot show the document, such as an expired token or a
 * redirect to another site. Its `content` is the message. The Console shows it with a way to retry.
 */
export const contentPreviewErrorName = "vitehub-content-preview-error"

/**
 * The search parameter of a signed link to one ref of a `github()` Source, such as `/tree/feat/x/-/guide?vitehub-content-token=…`.
 * `content.sources.sign()` makes the token and `content.sources.allow()` checks it.
 */
export const contentRefTokenParameter = "vitehub-content-token"
