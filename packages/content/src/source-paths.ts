import { AsyncLocalStorage } from "node:async_hooks"
import { posix } from "node:path"
import type { ComarkContent, ContentFile, ContentOptions, ContentPlugin, FileParsedContext } from "comark-content"
import slugify from "slugify"
import { contentErrorDiagnostics } from "./error-diagnostics.ts"

const versionPart = /^\d+(?:\.\d+)*(?:\.x)?$/
const droppedPathCharacters = /[^\p{L}\p{N}\p{M}\s$*_+~.()'"!\-:@]+/gu

function withoutComarkPathKeywords(name: string): string {
  const last = name.split(":").pop() ?? ""
  if (versionPart.test(last)) return last
  return last.replace(/^\d+\./, "").replace(/^index(\.draft)?$/, "").replace(/\.draft$/, "")
}

function restoreDroppedSegments(file: ContentFile, prefix?: string): void {
  const name = file.meta.kind === "media" ? `${file.meta.stem}${file.meta.extension}` : file.meta.stem
  let restored = false
  const parts = name.split("/").map((part) => {
    const segment = withoutComarkPathKeywords(part)
    const slug = slugify(segment)
    if (slug) return slug
    const fallback = segment.normalize().replace(droppedPathCharacters, "").replace(/^[\s-]+|[\s-]+$/g, "").replace(/[\s-]+/g, "-")
    if (fallback) restored = true
    return fallback
  })
  if (!restored) return
  const path = `/${parts.join("/")}`.replace(/\/$/, "")
  file.path = ((prefix ? posix.join(prefix, path) : path).replace(/\/$/, "") || "/").toLowerCase()
}

function rejectSharedPaths(sourceName: string, files: readonly ContentFile[]): void {
  const owners = new Map<string, string>()
  for (const file of files) {
    const key = `${file.meta.stem}${file.meta.extension}`
    const path = file.path.toLowerCase()
    const owner = owners.get(path)
    if (owner !== undefined) {
      throw contentErrorDiagnostics.CONTENT_R0003({ message: `[vitehub] Content Source ${JSON.stringify(sourceName)} has two files with the public path ${JSON.stringify(path)}: ${JSON.stringify(owner)} and ${JSON.stringify(key)}.` })
    }
    owners.set(path, key)
  }
}

function decodeUnicodePath(path: string): string {
  return path.replace(/(?:%[89a-f][0-9a-f])+/gi, (encoded) => {
    try {
      return decodeURIComponent(encoded)
    }
    catch {
      return encoded
    }
  })
}

export function addSourcePathLookup(instance: ComarkContent, options: ContentOptions): void {
  if (!options.plugins?.includes(sourcePathRules)) return
  const stat = instance.stat.bind(instance)
  instance.stat = (key) => {
    const item = stat(key)
    if (item || !key.startsWith("/") || !key.includes("%")) return item
    const decoded = decodeUnicodePath(key)
    return decoded === key ? item : stat(decoded)
  }
}

type SourceHooks = ComarkContent["hooks"]
const parseOnly = new AsyncLocalStorage<SourceHooks>()

export function parseContentWithoutIndexHooks<T>(instance: { hooks: SourceHooks }, parse: () => Promise<T>): Promise<T> {
  return parseOnly.run(instance.hooks, parse)
}

const sourcePathRules: ContentPlugin = {
  name: "vitehub:source-paths",
  setup({ hooks }) {
    const callHook = hooks.callHook
    hooks.callHook = (async (...args: ["file:parsed", FileParsedContext] | ["file:bulk:load", string, ContentFile[]]) => {
      if (args[0] === "file:parsed" && args[1].file && args[1].source) {
        restoreDroppedSegments(args[1].file, args[1].source.prefix)
      }
      if (args[0] === "file:bulk:load") {
        rejectSharedPaths(args[1], args[2])
        if (parseOnly.getStore() === hooks) return
      }
      return Reflect.apply(callHook, hooks, args)
    }) as typeof hooks.callHook
  },
}

export function withSourcePathRules(options: ContentOptions): ContentOptions {
  return { ...options, plugins: [sourcePathRules, ...options.plugins ?? []] }
}
