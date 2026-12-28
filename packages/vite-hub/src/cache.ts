import { defineCachedFunction as defineNitroCachedFunction, defineCachedHandler as defineNitroCachedHandler } from "nitro/cache"
import { defineHandler, toResponse, type EventHandler, type H3Event } from "nitro/h3"
import type { CachedFunctionOptions as NitroCachedFunctionOptions, CachedHandlerOptions as NitroCachedHandlerOptions } from "nitro/types"
import type { CachedFunction, CacheEntry, StorageInterface } from "ocache"

import { viteHubErrorDiagnostics } from "./error-diagnostics.ts"

/** Tags for one cache entry: a list, or a function of the cached function's arguments. */
export type CacheTags<ArgsT extends unknown[]> = readonly string[] | ((...args: ArgsT) => readonly string[] | Promise<readonly string[]>)

/** Nitro's cached function options, plus `tags` and `staleIfError`. */
export interface CachedFunctionOptions<T = unknown, ArgsT extends unknown[] = unknown[]> extends NitroCachedFunctionOptions<T, ArgsT> {
  /** Tags for each entry. `invalidateTag()` with one of them makes the next call run the function again. */
  tags?: CacheTags<ArgsT>
  /**
   * Seconds after `maxAge` during which a call that throws returns the stored value instead of the error.
   * The next call runs the function again.
   */
  staleIfError?: number
}

/** Nitro's cached handler options, plus `tags`. */
export interface CachedHandlerOptions extends NitroCachedHandlerOptions {
  /** Tags for each response. The function sees the same request as the handler. */
  tags?: CacheTags<[H3Event]>
}

const tagHeader = "x-vitehub-cache-tags"

/** Like Nitro's `defineCachedFunction()`, with `tags` and `staleIfError`. */
export function defineCachedFunction<T, ArgsT extends unknown[] = unknown[]>(
  fn: (...args: ArgsT) => T | Promise<T>,
  opts: CachedFunctionOptions<T, ArgsT> = {},
): CachedFunction<T, ArgsT> {
  const { staleIfError, ...options } = opts
  if (staleIfError !== undefined && !(typeof staleIfError === "number" && staleIfError >= 0 && Number.isFinite(staleIfError))) {
    throw viteHubErrorDiagnostics.VITE_HUB_CACHE_STALE_IF_ERROR_INVALID({ value: String(staleIfError) })
  }
  if (staleIfError && options.serialize) throw viteHubErrorDiagnostics.VITE_HUB_CACHE_STALE_IF_ERROR_WITH_SERIALIZE()
  return staleIfError ? defineStaleIfErrorFunction(fn, options, staleIfError) : defineTaggedFunction(fn, options)
}

function defineStaleIfErrorFunction<T, ArgsT extends unknown[]>(
  fn: (...args: ArgsT) => T | Promise<T>,
  options: Omit<CachedFunctionOptions<T, ArgsT>, "staleIfError">,
  staleIfError: number,
): CachedFunction<T, ArgsT> {
  const name = options.name ?? (fn.name || `anon_${hashText(String(fn))}`)
  const integrity = options.integrity ?? hashText(`${fn}${JSON.stringify(options, (_key, value: unknown) => typeof value === "function" ? String(value) : value)}`)
  const served = new Map<string, unknown>()
  const fallbacks = new Map<T, { entry: CacheEntry<T>, value: T }>()
  let inner: StorageInterface | undefined
  const store = (): StorageInterface => inner ??= typeof options.storage === "function" ? options.storage() : options.storage ?? nitroKVStorage()
  const storage = (): StorageInterface => ({
    binary: store().binary,
    maxEntryBytes: store().maxEntryBytes,
    get: key => store().get(key),
    set: async (key, value, opts) => {
      const stale = served.get(key)
      served.delete(key)
      if (stale !== undefined && typeof value === "object" && value !== null && "value" in value && value.value === stale) return
      await store().set(key, value, opts?.ttl ? { ttl: opts.ttl + staleIfError } : opts)
    },
  })
  let keysOf: (...args: ArgsT) => Promise<string[]> = async () => []
  const run = async (...args: ArgsT): Promise<T> => {
    try {
      return await fn(...args)
    } catch (error) {
      const keys = await keysOf(...args)
      for (const [index, key] of keys.entries()) {
        const entry = await store().get<CacheEntry<T>>(key)
        if (typeof entry !== "object" || entry === null) continue
        const value = await staleValue(entry, args)
        if (value === undefined) break
        if (options.onError) options.onError(error)
        else console.warn("[vitehub] The cached function threw, so it returns the stored value.", error)
        for (const written of keys.slice(0, index + 1)) served.set(written, entry.value)
        // SAFETY: this private token is unwrapped by serialize before ocache returns it.
        const token = {} as T
        fallbacks.set(token, { entry, value })
        return token
      }
      throw error
    }
  }
  const staleValue = async (entry: CacheEntry<T>, args: ArgsT): Promise<T | undefined> => {
    if (entry.integrity !== integrity || entry.value === undefined || typeof entry.mtime !== "number") return undefined
    if (Date.now() > entry.mtime + ((entry.maxAge ?? options.maxAge ?? 1) + staleIfError) * 1000) return undefined
    const decoded: CacheEntry<T> = entry.encoding === "base64" && typeof entry.value === "string"
      // SAFETY: ocache stores a cached Uint8Array as base64 text. The function returned that Uint8Array.
      ? { ...entry, encoding: undefined, value: decodeCachedBytes(entry.value) as T }
      : entry
    if (options.validate && await options.validate(decoded, { args }) === false) return undefined
    return decoded.value
  }
  const cached = defineTaggedFunction(run, {
    ...options,
    integrity,
    name,
    storage,
    getMaxAge: options.getMaxAge && ((entry) => {
      const fallback = entry.value === undefined ? undefined : fallbacks.get(entry.value)
      return fallback
        ? { maxAge: fallback.entry.maxAge, staleMaxAge: fallback.entry.staleMaxAge }
        : options.getMaxAge!(entry)
    }),
    serialize: (entry) => {
      if (entry.value === undefined) return undefined
      const fallback = fallbacks.get(entry.value)
      if (!fallback) return entry.value
      fallbacks.delete(entry.value)
      return fallback.value
    },
  })
  keysOf = cached.resolveKeys
  return cached
}

function decodeCachedBytes(value: string) {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

type HostLifetime = Pick<NitroCachedFunctionOptions, "waitUntil">

let host: Promise<HostLifetime> | undefined
function hostLifetime(): Promise<HostLifetime> {
  return host ??= import("cloudflare:workers").then(({ waitUntil }) => ({ waitUntil }), () => ({}))
}

function defineTaggedFunction<T, ArgsT extends unknown[]>(
  fn: (...args: ArgsT) => T | Promise<T>,
  opts: Omit<CachedFunctionOptions<T, ArgsT>, "staleIfError">,
): CachedFunction<T, ArgsT> {
  const defined = defineHeldFunction(fn, opts)
  if (opts.waitUntil) return defined
  let held: Promise<CachedFunction<T, ArgsT>> | undefined
  const cached = () => held ??= hostLifetime().then(lifetime => lifetime.waitUntil ? defineHeldFunction(fn, { ...opts, ...lifetime }) : defined)
  return Object.assign(async (...args: ArgsT) => (await cached())(...args), {
    resolveKeys: defined.resolveKeys,
    invalidate: async (...args: ArgsT) => (await cached()).invalidate(...args),
    expire: async (...args: ArgsT) => (await cached()).expire(...args),
  })
}

function defineHeldFunction<T, ArgsT extends unknown[]>(
  fn: (...args: ArgsT) => T | Promise<T>,
  opts: Omit<CachedFunctionOptions<T, ArgsT>, "staleIfError">,
): CachedFunction<T, ArgsT> {
  const { tags, validate, ...options } = opts
  if (!tags) return defineNitroCachedFunction(fn, opts)
  const startedAt = new WeakMap<object, number>()
  const create = (state: TagGenerationState = emptyTagState) => defineNitroCachedFunction(fn, {
    ...options,
    validate: async (entry, context) => {
      let start = startedAt.get(context)
      const first = start === undefined
      if (first) startedAt.set(context, start = Date.now())
      const useSnapshot = first || entry.status === "hit" || (state.checkedSeq === invalidationSeq && Date.now() === state.checkedAt)
      const valid = validate ? await validate(entry, context) !== false : entry.value !== undefined
      if (!valid) return false
      const since = Math.min(entry.mtime ?? start!, start!)
      return useSnapshot ? isNewer(state.times, since) : isNewerThanTags(await resolveTags(tags, context.args), since)
    },
  })
  const select = tagGeneration(create)
  const initial = create()
  return Object.assign(async (...args: ArgsT) => (await select(await resolveTags(tags, args)))(...args), {
    resolveKeys: initial.resolveKeys,
    invalidate: async (...args: ArgsT) => (await select(await resolveTags(tags, args))).invalidate(...args),
    expire: async (...args: ArgsT) => (await select(await resolveTags(tags, args))).expire(...args),
  })
}

/** Like Nitro's `defineCachedHandler()`, with `tags`. */
export function defineCachedHandler(handler: EventHandler, opts: CachedHandlerOptions = {}): EventHandler {
  const { tags, shouldBypassCache, shouldCache, ...options } = opts
  if (!tags) return defineNitroCachedHandler(handler, opts)
  const startedAt = new WeakMap<object, number>()
  const pendingWrites = new Map<string, { count: number, instant: boolean }>()
  const markPendingWrite = (header: string, instant: boolean) => {
    const existing = pendingWrites.get(header)
    if (existing) {
      existing.count++
      existing.instant = existing.instant && instant
    }
    else {
      pendingWrites.set(header, { count: 1, instant })
      if (pendingWrites.size > maxTagLists) pendingWrites.delete(pendingWrites.keys().next().value!)
    }
  }
  const takePendingWrite = (header: string | undefined): { instant: boolean } | undefined => {
    if (!header) return undefined
    const entry = pendingWrites.get(header)
    if (!entry) return undefined
    if (entry.count === 1) pendingWrites.delete(header)
    else entry.count--
    return entry
  }
  const select = tagGeneration((state) => {
    const tagged: NitroCachedHandlerOptions & { toResponse: (value: unknown, event: H3Event) => Promise<Response> } = {
      ...options,
      shouldBypassCache: (event) => {
        startedAt.set(event, Date.now())
        return shouldBypassCache?.(event) ?? false
      },
      shouldCache: async (entry) => {
        if (shouldCache && await shouldCache(entry) === false) return false
        const rawHeader = entry.headers[tagHeader]
        const pendingWrite = takePendingWrite(rawHeader)
        const stamp = readTagHeader(rawHeader)
        if (!stamp) return true
        if (sameTags(stamp.tags, state.tags) && state.checkedSeq === invalidationSeq && (!pendingWrite || (pendingWrite.instant && Date.now() === state.checkedAt))) {
          return isNewer(state.times, stamp.start)
        }
        return await isNewerThanTags(stamp.tags, stamp.start)
      },
      toResponse: async (value, event) => {
        const now = Date.now()
        const start = startedAt.get(event) ?? now
        const response = await toResponse(value, event)
        const headers = new Headers(response.headers)
        const headerValue = `${start} ${(await resolveTags(tags, [event])).map(encodeURIComponent).join(",")}`
        markPendingWrite(headerValue, now === start)
        headers.set(tagHeader, headerValue)
        return new Response(response.body, { headers, status: response.status, statusText: response.statusText })
      },
    }
    return defineNitroCachedHandler(handler, tagged)
  })
  return defineHandler(async (event) => {
    const cached = await select(await resolveTags(tags, [event]))
    const response = await cached(event)
    if (response instanceof Response) response.headers.delete(tagHeader)
    return response
  })
}

let invalidationSeq = 0

/** Makes the next call of every cached function or handler with one of these tags run again. */
export async function invalidateTag(tags: string | readonly string[]): Promise<void> {
  const list = checkTags(typeof tags === "string" ? [tags] : tags)
  invalidationSeq++
  const time = Date.now()
  const storage = await tagStorage()
  await Promise.all(list.map(tag => storage.setItem(tagKey(tag), time)))
  invalidationSeq++
}

async function resolveTags<ArgsT extends unknown[]>(tags: CacheTags<ArgsT>, args: ArgsT): Promise<readonly string[]> {
  return checkTags(typeof tags === "function" ? await tags(...args) : tags)
}

function checkTags(tags: unknown): readonly string[] {
  if (!Array.isArray(tags) || !tags.every(tag => typeof tag === "string" && tag !== "")) {
    throw viteHubErrorDiagnostics.VITE_HUB_CACHE_TAG_INVALID({ message: `[vitehub] Cache tags must be non-empty strings, but got ${JSON.stringify(tags)}.` })
  }
  return tags
}

let kv: typeof import("nitro/kv") | undefined
async function tagStorage() {
  kv ??= await import("nitro/kv")
  return kv.useKV("cache")
}

function tagKey(tag: string): string {
  return `tags:${encodeURIComponent(tag)}`
}

async function readTagTimes(tags: readonly string[]): Promise<unknown[]> {
  if (tags.length === 0) return []
  const storage = await tagStorage()
  if (tags.length === 1 || typeof storage.getItems !== "function") {
    return Promise.all(tags.map(tag => storage.getItem(tagKey(tag))))
  }
  const keys = tags.map(tagKey)
  const items = await storage.getItems(keys)
  if (items.length === keys.length) {
    let aligned = true
    for (let index = 0; index < keys.length; index++) {
      if (items[index]!.key !== keys[index]) {
        aligned = false
        break
      }
    }
    if (aligned) return items.map(item => item.value)
  }
  const byKey = new Map<string, unknown>()
  for (const item of items) byKey.set(item.key, item.value)
  return keys.map(key => byKey.get(key) ?? null)
}

async function isNewerThanTags(tags: readonly string[], since: number): Promise<boolean> {
  if (tags.length === 0) return true
  return isNewer(await readTagTimes(tags), since)
}

function sameTags(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) return false
  }
  return true
}

function isNewer(times: readonly unknown[], since: number): boolean {
  return times.every(time => typeof time !== "number" || time < since)
}

function nitroKVStorage(): StorageInterface {
  const storage = async () => {
    kv ??= await import("nitro/kv")
    return kv.useKV()
  }
  return {
    // SAFETY: Nitro's own KV cache adapter returns what unstorage parsed, too. ocache checks the entry shape.
    get: async <V>(key: string) => (await storage()).getItem(key) as Promise<V | null>,
    set: async (key, value, opts) => {
      if (typeof value === "object") await (await storage()).setItem(key, value, opts?.ttl ? { ttl: opts.ttl } : undefined)
    },
  }
}

function hashText(text: string): string {
  let h1 = 0xDEADBEEF
  let h2 = 0x41C6CE57
  for (let index = 0; index < text.length; index++) {
    const char = text.charCodeAt(index)
    h1 = Math.imul(h1 ^ char, 2654435761)
    h2 = Math.imul(h2 ^ char, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

function readTagHeader(value: string | undefined): { start: number, tags: string[] } | undefined {
  if (!value) return undefined
  const [start, tags = ""] = value.split(" ")
  return { start: Number(start), tags: tags ? tags.split(",").map(decodeURIComponent) : [] }
}

const maxTagLists = 1000

interface TagGenerationState {
  readonly tags: readonly string[]
  readonly times: readonly unknown[]
  checkedAt: number
  checkedSeq: number
}

const emptyTagState: TagGenerationState = { tags: [], times: [], checkedAt: 0, checkedSeq: -1 }

function tagGeneration<T>(create: (state: TagGenerationState) => T): (tags: readonly string[]) => Promise<T> {
  const generations = new Map<string, { times: string, state: TagGenerationState, instance: T }>()
  return async (tags) => {
    const checkedSeq = invalidationSeq
    const times = await readTagTimes(tags)
    const checkedAt = Date.now()
    const key = JSON.stringify(tags)
    const stamp = JSON.stringify(times)
    let generation = generations.get(key)
    generations.delete(key)
    if (generation?.times === stamp) {
      generation.state.checkedAt = checkedAt
      generation.state.checkedSeq = checkedSeq
    }
    else {
      const state: TagGenerationState = { tags, times, checkedAt, checkedSeq }
      generation = { times: stamp, state, instance: create(state) }
    }
    generations.set(key, generation)
    if (generations.size > maxTagLists) generations.delete(generations.keys().next().value!)
    return generation.instance
  }
}
