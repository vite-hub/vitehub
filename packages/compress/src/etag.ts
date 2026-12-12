/**
 * Contract: weak ETag generation, weakening, and weak `If-None-Match` comparison (RFC 9110 section 13.1.2).
 * `bodyTag` hashes identity bytes with Web Crypto SHA-1 to produce `W/"<hex length>-<base64url>"`.
 * Does not read or mutate `Headers` objects and does not import `node:*`.
 */
export async function bodyTag(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-1", bytes))
  const base64 = btoa(String.fromCharCode(...hash))
  const url = base64.replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_")
  return `W/"${bytes.byteLength.toString(16)}-${url}"`
}

/** Marks a strong ETag weak; a weak one stays as it is. */
export function weaken(tag: string): string {
  return tag.startsWith("W/") ? tag : `W/${tag}`
}

/** Whether `If-None-Match` matches the tag by weak comparison (RFC 9110 section 13.1.2). */
export function matches(ifNoneMatch: string, etag: string): boolean {
  if (ifNoneMatch.trim() === "*") return true
  const opaque = strip(etag)
  for (const [candidate] of ifNoneMatch.matchAll(/(?:W\/)?"[^"]*"/g)) {
    if (strip(candidate) === opaque) return true
  }
  return false
}

function strip(tag: string): string {
  return tag.startsWith("W/") ? tag.slice(2) : tag
}
