/** A facet of a Bluesky post. Links and mentions only. */
export interface BlueskyPostFacet {
  $type?: "app.bsky.richtext.facet"
  index: { byteStart: number, byteEnd: number }
  features: Array<{ $type: "app.bsky.richtext.facet#link", uri: string } | { $type: "app.bsky.richtext.facet#mention", did: string }>
}

const encoder = new TextEncoder()
const segmenter = new Intl.Segmenter()

/** The length that Bluesky limits to 300: user-visible characters, not code units. */
export function graphemeLength(text: string): number {
  let length = 0
  for (const _ of segmenter.segment(text)) length++
  return length
}

function byteOffset(text: string, index: number): number {
  return encoder.encode(text.slice(0, index)).byteLength
}

/** Finds `http://` and `https://` links in text, with the rules of `@atproto/api`'s `RichText`. `index` is in UTF-8 bytes, as in a facet. */
export function detectLinks(text: string): Array<{ uri: string, index: BlueskyPostFacet["index"] }> {
  return [...text.matchAll(/(^|\s|\()(https?:\/\/\S+)/gi)].map((match) => {
    let uri = match[2]!
    const start = text.indexOf(uri, match.index)
    if (/[.,;:!?]$/.test(uri)) uri = uri.slice(0, -1)
    if (uri.endsWith(")") && !uri.includes("(")) uri = uri.slice(0, -1)
    return { uri, index: { byteStart: byteOffset(text, start), byteEnd: byteOffset(text, start + uri.length) } }
  })
}

/**
 * Finds `https://` links and `@handle.domain` mentions, with the rules of `@atproto/api`'s `RichText`. `resolveHandle`
 * returns the DID of a handle. A mention that does not resolve stays plain text.
 */
export async function detectFacets(text: string, resolveHandle: (handle: string) => Promise<string | undefined>): Promise<BlueskyPostFacet[] | undefined> {
  const facets: BlueskyPostFacet[] = []
  const mentions: Array<{ handle: string, start: number }> = []
  for (const match of text.matchAll(/(^|\s|\()(@)([a-zA-Z0-9.-]+)(\b)/g)) {
    const handle = match[3]!
    if (!handle.includes(".")) continue
    mentions.push({ handle, start: text.indexOf(handle, match.index) - 1 })
  }
  const resolved = new Map<string, Promise<string | undefined>>()
  const resolveOnce = (handle: string): Promise<string | undefined> => {
    const key = handle.toLowerCase()
    let pending = resolved.get(key)
    if (!pending) {
      pending = resolveHandle(handle)
      resolved.set(key, pending)
    }
    return pending
  }
  const dids = await Promise.all(mentions.map(mention => resolveOnce(mention.handle)))
  mentions.forEach(({ handle, start }, position) => {
    const did = dids[position]
    if (did) {
      facets.push({
        $type: "app.bsky.richtext.facet",
        index: { byteStart: byteOffset(text, start), byteEnd: byteOffset(text, start + handle.length + 1) },
        features: [{ $type: "app.bsky.richtext.facet#mention", did }],
      })
    }
  })
  for (const { uri, index } of detectLinks(text)) facets.push({ index, features: [{ $type: "app.bsky.richtext.facet#link", uri }] })
  return facets.length ? facets.sort((a, b) => a.index.byteStart - b.index.byteStart) : undefined
}
