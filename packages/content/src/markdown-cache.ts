/**
 * Cache completed Markdown reads per collection. Pending reads share one promise. Hook reads can cross
 * collections and concurrent call chains, so check the graph of pending reads before waiting on a parse.
 */
import { AsyncLocalStorage } from "node:async_hooks"
import type { MarkdownDocument } from "comark"
import { BoundedCache } from "./bounded-cache.ts"
import { contentErrorDiagnostics } from "./error-diagnostics.ts"
import type { ContentCollectionsOptions } from "./collections-runtime.ts"

type PreviewFrame = NonNullable<ReturnType<NonNullable<ContentCollectionsOptions["previewFrame"]>>>
type Nodes = MarkdownDocument["nodes"]
interface Parse {
  waits: Parse[]
  result: Promise<Nodes>
}

const current = new AsyncLocalStorage<Parse>()

function reaches(start: Parse, target: Parse): boolean {
  const pending = new Set([start])
  for (const parse of pending) {
    if (parse === target) return true
    for (const next of parse.waits) pending.add(next)
  }
  return false
}

export function createMarkdownCache() {
  const completed = new BoundedCache<Promise<Nodes>>(256)
  const pending = new Map<string, Parse>()
  return async (key: string, path: string, load: () => Promise<Nodes>): Promise<Nodes> => {
    const cached = completed.get(key)
    if (cached) return await cached
    let parse = pending.get(key)
    if (!parse) {
      const entry: Parse = {
        waits: [],
        result: Promise.resolve().then(() => current.run(entry, load)).then(nodes => {
          completed.set(key, entry.result)
          return nodes
        }).finally(() => pending.delete(key)),
      }
      pending.set(key, entry)
      parse = entry
    }
    const parent = current.getStore()
    if (!parent) return await parse.result
    if (reaches(parse, parent)) throw contentErrorDiagnostics.CONTENT_PARSER_CYCLE({ path })
    parent.waits.push(parse)
    try {
      return await parse.result
    }
    finally {
      parent.waits.splice(parent.waits.indexOf(parse), 1)
    }
  }
}

/** Source reads can depend on a private ref or request. Only nested reads of this parse share its cache. */
export function createScopedMarkdownCache() {
  const scope = new AsyncLocalStorage<ReturnType<typeof createMarkdownCache>>()
  return async (...args: Parameters<ReturnType<typeof createMarkdownCache>>) => {
    const active = scope.getStore()
    if (active) return await active(...args)
    const cache = createMarkdownCache()
    return await scope.run(cache, () => cache(...args))
  }
}

export function createPreviewKey(digest: (text: string) => Promise<string>, state: (ref: "draft" | "published") => Promise<{ opened?: { key: string } | undefined }>) {
  const identities = new WeakMap<PreviewFrame, Promise<string>>()
  function identify(frame?: PreviewFrame) {
    if (!frame) return undefined
    let identity = identities.get(frame)
    if (!identity) {
      identity = digest(JSON.stringify(frame))
      identities.set(frame, identity)
    }
    return identity
  }
  return async (frame?: PreviewFrame) => {
    const [id, draft, published] = await Promise.all([identify(frame), state("draft"), state("published")])
    return [id, draft.opened?.key, published.opened?.key]
  }
}
