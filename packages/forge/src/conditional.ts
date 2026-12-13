import { createHash } from "node:crypto"

/** A response body that a later request can revalidate with `If-None-Match`. */
export interface ForgeCachedResponse {
  etag: string
  body: string
  /** The headers that a `304` does not repeat, such as `content-type` and `link`. */
  headers: [string, string][]
}

/** Where conditional requests keep their validators and bodies. Keys are opaque hashes. */
export interface ForgeResponseCache {
  get(key: string): ForgeCachedResponse | undefined
  set(key: string, value: ForgeCachedResponse): void
  delete(key: string): void
  /** Bodies larger than this (in characters) are skipped while streaming. */
  readonly maxEntrySize?: number
}

export interface ForgeConditionalRequests {
  /**
   * Who may reuse an entry. Default: the request's `Authorization` header. Pass something stable such as
   * `app:<appId>:<installationId>` so a rotated installation token keeps the entries of the one before it.
   */
  identity?: string
  /** Default: one in-memory cache shared by every provider in the process. */
  cache?: ForgeResponseCache
}

export interface ForgeMemoryCacheOptions {
  /** Default 32 MiB, counted in body characters. */
  maxSize?: number
  /** Bodies larger than this are not kept. Default 1 MiB. */
  maxEntrySize?: number
}

const storedHeaders = ["content-type", "link", "last-modified"]
const bodyHeaders = ["content-length", "content-encoding", "transfer-encoding"]

function pickStoredHeaders(headers: Headers): [string, string][] {
  return storedHeaders.flatMap((name) => {
    const value = headers.get(name)
    return value === null ? [] : [[name, value] as [string, string]]
  })
}

function sameEntry(a: ForgeCachedResponse, b: ForgeCachedResponse) {
  return a.etag === b.etag && a.body === b.body && JSON.stringify(a.headers) === JSON.stringify(b.headers)
}

/** An in-memory LRU of Forge responses, bounded by the total size of the bodies it keeps. */
export function forgeMemoryCache(options: ForgeMemoryCacheOptions = {}): ForgeResponseCache {
  const maxSize = options.maxSize ?? 32 * 1024 * 1024
  const maxEntrySize = options.maxEntrySize ?? 1024 * 1024
  const entries = new Map<string, ForgeCachedResponse>()
  let size = 0
  const remove = (key: string) => {
    const entry = entries.get(key)
    if (!entry) return
    entries.delete(key)
    size -= entry.body.length
  }
  return {
    get(key) {
      const entry = entries.get(key)
      if (!entry) return undefined
      entries.delete(key)
      entries.set(key, entry)
      return entry
    },
    set(key, value) {
      remove(key)
      if (value.body.length > maxEntrySize) return
      entries.set(key, value)
      size += value.body.length
      while (size > maxSize) remove(entries.keys().next().value!)
    },
    delete: remove,
    maxEntrySize: Math.min(maxEntrySize, maxSize),
  }
}

const sharedCache = forgeMemoryCache()

/**
 * Wrap `fetch` so authenticated GETs send `If-None-Match` with the ETag of the last response, and a `304`
 * returns that response's body again. GitHub does not count a `304` against the primary rate limit.
 * Every read still reaches the Forge, so a cached body is only returned when the Forge says it is current.
 */
export function conditionalFetch(fetcher: typeof fetch, options: ForgeConditionalRequests = {}): typeof fetch {
  return createConditionalFetch(fetcher, options)
}

export function createConditionalFetch(
  fetcher: typeof fetch,
  options: ForgeConditionalRequests,
  mapBodyError?: (cause: unknown, url: string, signal?: AbortSignal | null) => unknown,
): typeof fetch {
  const cache = options.cache ?? sharedCache
  return async (input, init) => {
    const request = input instanceof Request ? input : undefined
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase()
    const { headers: inputHeaders = request?.headers } = init ?? {}
    const headers = new Headers(inputHeaders)
    const authorization = headers.get("authorization")
    if (method !== "GET" || !authorization || headers.has("if-none-match") || headers.has("if-modified-since")) return await fetcher(input, init)
    const url = request?.url ?? String(input)
    const key = createHash("sha256").update(`${options.identity ?? authorization}\0${url}\0${headers.get("accept") ?? ""}`).digest("base64url")
    const cached = cache.get(key)
    if (cached) headers.set("if-none-match", cached.etag)
    const response = await fetcher(input, { ...init, headers })
    if (response.status === 304 && cached) {
      const merged = new Headers(cached.headers)
      for (const [name, value] of response.headers) {
        if (!bodyHeaders.includes(name)) merged.set(name, value)
      }
      const revalidated = { etag: response.headers.get("etag") ?? cached.etag, body: cached.body, headers: pickStoredHeaders(merged) }
      if (!sameEntry(revalidated, cached)) {
        const current = cache.get(key)
        if (current && sameEntry(current, cached)) cache.set(key, revalidated)
      }
      return new Response(cached.body, { status: 200, statusText: "OK", headers: merged })
    }
    const etag = response.headers.get("etag")
    if (response.status !== 200 || !etag || response.redirected || !response.headers.get("content-type")?.includes("json")) {
      if (cached) cache.delete(key)
      return response
    }
    if (cached) cache.delete(key)
    const maxEntrySize = cache.maxEntrySize ?? Number.POSITIVE_INFINITY
    const savedHeaders = pickStoredHeaders(response.headers)
    if (!response.body) {
      if (maxEntrySize >= 0) cache.set(key, { etag, body: "", headers: savedHeaders })
      return response
    }
    const contentLength = response.headers.get("content-length")
    const knownOversized = !response.headers.has("content-encoding")
      && contentLength !== null
      && /^\d+$/.test(contentLength)
      && Number(contentLength) > maxEntrySize * 4
    if (knownOversized && !mapBodyError) return response
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    const chunks: string[] = []
    let bufferedChars = 0
    let caching = !knownOversized && maxEntrySize >= 0
    const stream = new ReadableStream({
      type: "bytes",
      async pull(controller) {
        try {
          const read = () => reader.read().catch((cause: unknown) => {
            throw mapBodyError ? mapBodyError(cause, url, init?.signal ?? request?.signal) : cause
          })
          let { done, value } = await read()
          while (!done && value?.byteLength === 0) ({ done, value } = await read())
          if (done) {
            if (caching) {
              const tail = decoder.decode()
              bufferedChars += tail.length
              if (bufferedChars <= maxEntrySize) {
                if (tail) chunks.push(tail)
                cache.set(key, { etag, body: chunks.join(""), headers: savedHeaders })
              }
              chunks.length = 0
              caching = false
            }
            controller.close()
            controller.byobRequest?.respond(0)
            return
          }
          if (caching) {
            const text = decoder.decode(value, { stream: true })
            bufferedChars += text.length
            if (bufferedChars > maxEntrySize) {
              chunks.length = 0
              caching = false
            }
            else if (text) {
              chunks.push(text)
            }
          }
          if (value) controller.enqueue(new Uint8Array(value))
        }
        catch (error) {
          chunks.length = 0
          caching = false
          controller.error(error)
        }
      },
      async cancel(reason) {
        chunks.length = 0
        caching = false
        await reader.cancel(reason)
      },
    })
    const copy = new Headers(response.headers)
    if (!knownOversized) for (const name of bodyHeaders) copy.delete(name)
    return new Response(stream, { status: response.status, statusText: response.statusText, headers: copy })
  }
}
