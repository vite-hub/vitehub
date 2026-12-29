import { createHash } from "node:crypto"
import { copyFile, mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises"
import { createRequire, isBuiltin } from "node:module"
import { basename, dirname, isAbsolute, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import type { ESTree, Rolldown } from "vite"

import { isPlainObject } from "../object.ts"
import { encodedAliasExactMarker, encodedAliasPrefixMarker, type ViteAlias } from "./bundle-options.ts"
import { markdownTemplateRuntimeSpecifier, parseMarkdownTemplateRequest, renderMarkdownTemplateModule } from "./markdown-template.ts"
import { moduleLanguage, walk } from "./ast-walk.ts"
import { parseViteRawRequest, resolveViteRawSpecifier } from "./vite-raw.ts"

type Plugin = Rolldown.Plugin
type PluginContext = Rolldown.PluginContext
type ResolvedId = Rolldown.ResolvedId
type ImportKind = Rolldown.ImportKind
type Node = ESTree.Node

export interface BundleEsmEntryOptions {
  alias?: Record<string, string> | ViteAlias[]
  banner?: string
  conditions?: string[]
  define?: Record<string, string>
  extensions?: string[]
  /** Import paths to leave as imports. `*` matches any text, and a package name also matches its subpaths. */
  external?: string[]
  format?: "esm" | "cjs"
  /** Keeps function and class names. Defaults to true when syntax or identifiers are minified. */
  keepNames?: boolean
  mainFields?: string[]
  minifyIdentifiers?: boolean
  minifySyntax?: boolean
  minifyWhitespace?: boolean
  packages?: "bundle" | "external"
  platform?: "browser" | "node" | "neutral"
  plugins?: Plugin[]
  preserveSymlinks?: boolean
  rootDir?: string
  /** Reverse package aliases for the entry itself, in addition to its imports. Defaults to true. */
  resolveEntryPackageAliases?: boolean
  signal?: AbortSignal
  /**
   * By default, each module uses the `paths` and compiler options of its nearest tsconfig.json. Pass `false` for a
   * generated entry that imports no app module through tsconfig `paths`, so the bundle does not depend on the app's
   * tsconfig files. A Nuxt app's tsconfig.json references `.nuxt/tsconfig.*.json`, which do not exist before
   * `nuxt prepare` writes them.
   */
  tsconfig?: false
  workingDir?: string
}

const viteRawPrefix = "\0vitehub-vite-raw:"
const markdownTemplatePrefix = "\0vitehub-markdown-template:"
const skipMarkdownTemplateResolve = "vitehubSkipMarkdownTemplateResolve"
const skipResolvedAlias = "vitehubSkipResolvedAlias"
const resolvingViteAlias = "vitehubResolvingAlias"

/**
 * Vite 8 bundles with Rolldown, so the app already has it. Load the copy next to `vite`, or `vite/rolldown` with
 * Vite+, instead of installing a second bundler.
 */
export async function importRolldown(): Promise<typeof Rolldown> {
  let entry: string
  try {
    entry = createRequire(import.meta.resolve("vite")).resolve("rolldown")
  }
  catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "MODULE_NOT_FOUND") throw error
    entry = createRequire(import.meta.url).resolve("vite/rolldown")
  }
  return await import(pathToFileURL(entry).href)
}

/** Loads the built-in plugins from the bundler's Rolldown package directory or entry when supplied. */
export async function importRolldownExperimental(root: string, rolldownPath?: string): Promise<{ viteImportGlobPlugin: (config: { root: string }) => Rolldown.RolldownPluginOption }> {
  return await import(pathToFileURL(await resolveRolldownExperimentalEntry(root, rolldownPath)).href)
}

async function resolveRolldownExperimentalEntry(root: string, rolldownPath?: string): Promise<string> {
  if (rolldownPath) {
    const path = await realpath(rolldownPath.startsWith("file:") ? fileURLToPath(rolldownPath) : resolve(root, rolldownPath))
    const importer = (await stat(path)).isDirectory() ? join(path, "package.json") : path
    return createRequire(importer).resolve("rolldown/experimental")
  }

  const require = createRequire(import.meta.url)
  try {
    return require.resolve("rolldown/experimental", { paths: [root, dirname(fileURLToPath(import.meta.resolve("vite")))] })
  }
  catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "MODULE_NOT_FOUND") throw error
    return require.resolve("vite/rolldown/experimental")
  }
}

function normalizePathSeparators(path: string): string {
  return path.replaceAll("\\", "/")
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function isRelativeSpecifier(path: string): boolean {
  return /^\.\.?[\\/]/.test(path)
}

function isBareSpecifier(id: string): boolean {
  return !/^(?:\.{1,2}(?:[\\/]|$)|[\\/]|[A-Za-z]:[\\/]|\0|#|[a-z][a-z0-9+.-]*:)/i.test(id)
}

function importerDir(importer: string | undefined, workingDir: string): string {
  return importer && isAbsolute(importer) ? dirname(importer) : workingDir
}

function importerFor(importer: string | undefined, workingDir: string): string {
  return importer ?? join(workingDir, "__vitehub_entry__.js")
}

function isFileResolution(resolved: ResolvedId | null): resolved is ResolvedId {
  return Boolean(resolved && !resolved.external && isAbsolute(resolved.id) && !resolved.id.startsWith("\0"))
}

interface CompiledPackageExports {
  exactTargets: Map<string, string[]>
  hasExports: boolean
  wildcardTargets: Array<{ pattern: RegExp, suffix: string }>
}

/** Shared filesystem and manifest cache for resolved-alias plugins across build variants. */
export interface ResolvedAliasCache {
  packageExports: Map<string, Promise<CompiledPackageExports | undefined>>
  realpaths: Map<string, Promise<string>>
}

/** Creates a cache that multiple resolved-alias plugins can share across build variants. */
export function createResolvedAliasCache(): ResolvedAliasCache {
  return { packageExports: new Map(), realpaths: new Map() }
}

function cachedRealpath(path: string, cache: Map<string, Promise<string>>): Promise<string> {
  let pending = cache.get(path)
  if (!pending) {
    pending = realpath(path).then(normalizePathSeparators, () => path)
    cache.set(path, pending)
  }
  return pending
}

function compilePackageExports(exportsValue: unknown): CompiledPackageExports {
  const exactTargets = new Map<string, string[]>()
  const wildcardTargets: Array<{ pattern: RegExp, suffix: string }> = []
  if (exportsValue === undefined) return { exactTargets, hasExports: false, wildcardTargets }
  const addExact = (target: string, suffix: string) => {
    let list = exactTargets.get(target)
    if (!list) {
      list = []
      exactTargets.set(target, list)
    }
    list.push(suffix)
  }
  if (typeof exportsValue === "string") {
    addExact(normalizePathSeparators(exportsValue).replace(/^\.\//, ""), "")
    return { exactTargets, hasExports: true, wildcardTargets }
  }
  if (!Array.isArray(exportsValue) && !isPlainObject(exportsValue)) {
    return { exactTargets, hasExports: true, wildcardTargets }
  }
  const exportEntries = isPlainObject(exportsValue) && Object.keys(exportsValue).some(exportKey => exportKey.startsWith("."))
    ? Object.entries(exportsValue)
    : [[".", exportsValue] as const]
  for (const [exportKey, target] of exportEntries) {
    const suffix = exportKey.slice(1)
    const targets: unknown[] = [target]
    for (let cursor = 0; cursor < targets.length; cursor++) {
      const value = targets[cursor]
      if (typeof value === "string") {
        const normalizedTarget = normalizePathSeparators(value).replace(/^\.\//, "")
        const targetParts = normalizedTarget.split("*")
        if (targetParts.length === 1) {
          addExact(normalizedTarget, suffix)
          continue
        }
        const targetPattern = `${escapeRegExp(targetParts[0]!)}(.*?)${targetParts.slice(1)
          .map((part, index) => `${index ? "\\1" : ""}${escapeRegExp(part)}`)
          .join("")}`
        wildcardTargets.push({ pattern: new RegExp(`^${targetPattern}$`), suffix })
      }
      else if (Array.isArray(value)) {
        targets.push(...value)
      }
      else if (isPlainObject(value)) {
        targets.push(...Object.values(value))
      }
    }
  }
  return { exactTargets, hasExports: true, wildcardTargets }
}

function loadCompiledPackageExports(resolutionScope: string, cache: Map<string, Promise<CompiledPackageExports | undefined>>): Promise<CompiledPackageExports | undefined> {
  let pending = cache.get(resolutionScope)
  if (!pending) {
    pending = readFile(resolve(resolutionScope, "package.json"), "utf8").then((contents) => {
      const parsed: unknown = JSON.parse(contents)
      if (!isPlainObject(parsed)) return undefined
      return compilePackageExports(parsed.exports)
    })
    cache.set(resolutionScope, pending)
  }
  return pending
}

function matchCompiledPackageExports(packageName: string, compiled: CompiledPackageExports, packageRelativePath: string): string[] {
  const candidates: string[] = []
  const exactSuffixes = compiled.exactTargets.get(packageRelativePath)
  if (exactSuffixes) {
    for (const suffix of exactSuffixes) candidates.push(`${packageName}${suffix}`)
  }
  for (const { pattern, suffix } of compiled.wildcardTargets) {
    const wildcard = pattern.exec(packageRelativePath)?.[1]
    if (wildcard !== undefined) candidates.push(`${packageName}${suffix.replace("*", wildcard)}`)
  }
  return candidates
}

interface ResolvedBareAliasPaths {
  canonical: string
  normalized: string
  publicSpecifier?: string
}

interface ResolveRequest {
  custom: Rolldown.CustomPluginOptions | undefined
  importer: string | undefined
  isEntry: boolean
  kind: ImportKind | undefined
}

function resolveFrom(context: PluginContext, specifier: string, request: ResolveRequest, workingDir: string, flag: string): Promise<ResolvedId | null> {
  return context.resolve(specifier, importerFor(request.importer, workingDir), {
    custom: { ...request.custom, [flag]: true },
    isEntry: request.isEntry,
    kind: request.kind,
    skipSelf: true,
  })
}

interface ResolvedAliasEntry {
  canonicalSpecifier: string
  index: number
  isAbsoluteSpecifier: boolean
  prefix: boolean
  replacement: string
  specifier: string
}

interface BareReverseAliasEntry {
  alias: ResolvedAliasEntry
  isRelativePrefix: boolean
  isScopedPrefix: boolean
  packageAlias: string
  packageName: string
}

function pickFirstMatch(exact: ResolvedAliasEntry | undefined, prefix: ResolvedAliasEntry | undefined): ResolvedAliasEntry | undefined {
  if (!exact) return prefix
  if (!prefix) return exact
  return exact.index < prefix.index ? exact : prefix
}

export function createResolvedAliasPlugin(
  aliases: Record<string, string> | undefined,
  aliasResolveDir: string,
  workingDir: string,
  resolveEntryPackageAliases = true,
  sharedCache?: ResolvedAliasCache,
): Plugin | undefined {
  const entries = Object.entries(aliases || {})
  if (!entries.length) return
  const cache = sharedCache ?? createResolvedAliasCache()
  const indexedAliases = Promise.all(entries.map(async ([encodedSpecifier, replacement], index): Promise<ResolvedAliasEntry> => {
    const prefixMarkerIndex = encodedSpecifier.lastIndexOf(encodedAliasPrefixMarker)
    const exactMarkerIndex = encodedSpecifier.lastIndexOf(encodedAliasExactMarker)
    const explicitlyEncodedPrefix = prefixMarkerIndex !== -1
    const markerIndex = Math.max(prefixMarkerIndex, exactMarkerIndex)
    const specifier = markerIndex === -1 ? encodedSpecifier : encodedSpecifier.slice(0, markerIndex)
    const prefix = explicitlyEncodedPrefix || (specifier.endsWith("/") && !Object.hasOwn(aliases!, `${specifier}/`))
    const isAbsoluteSpecifier = isAbsolute(specifier)
    const resolvedSpecifier = isAbsoluteSpecifier ? normalizePathSeparators(resolve(specifier)) : specifier
    const canonicalSpecifier = isAbsoluteSpecifier
      ? await cachedRealpath(resolvedSpecifier, cache.realpaths)
      : resolvedSpecifier
    const resolvedReplacement = isAbsolute(replacement)
      ? normalizePathSeparators(resolve(replacement))
      : replacement
    return {
      canonicalSpecifier: `${canonicalSpecifier}${prefix && !canonicalSpecifier.endsWith("/") ? "/" : ""}`,
      index,
      isAbsoluteSpecifier,
      prefix,
      replacement: `${resolvedReplacement}${prefix && !/[\\/]$/.test(resolvedReplacement) ? "/" : ""}`,
      specifier: `${resolvedSpecifier}${prefix && !resolvedSpecifier.endsWith("/") ? "/" : ""}`,
    }
  })).then((resolved) => {
    const relativeExact = new Map<string, ResolvedAliasEntry>()
    const relativePrefixes: ResolvedAliasEntry[] = []
    const exactBySpecifier = new Map<string, ResolvedAliasEntry>()
    const exactByCanonical = new Map<string, ResolvedAliasEntry>()
    const allPrefixes: ResolvedAliasEntry[] = []
    const absolutePrefixes: ResolvedAliasEntry[] = []
    const bareReverseCandidates: BareReverseAliasEntry[] = []
    let hasAbsoluteAlias = false
    for (const alias of resolved) {
      if (isRelativeSpecifier(alias.specifier)) {
        if (alias.prefix) relativePrefixes.push(alias)
        else if (!relativeExact.has(alias.specifier)) relativeExact.set(alias.specifier, alias)
      }
      if (alias.prefix) {
        allPrefixes.push(alias)
        if (alias.isAbsoluteSpecifier) absolutePrefixes.push(alias)
      }
      else {
        if (!exactBySpecifier.has(alias.specifier)) exactBySpecifier.set(alias.specifier, alias)
        if (!exactByCanonical.has(alias.canonicalSpecifier)) exactByCanonical.set(alias.canonicalSpecifier, alias)
      }
      if (alias.isAbsoluteSpecifier) {
        hasAbsoluteAlias = true
        continue
      }
      if (parseViteRawRequest(alias.specifier) || (alias.prefix && alias.specifier.startsWith("#"))) continue
      const packageAlias = alias.prefix ? alias.specifier.replace(/\/$/, "") : alias.specifier
      const aliasSegments = packageAlias.split("/")
      if (!alias.prefix && aliasSegments.length === 1 && packageAlias.startsWith("@")) continue
      const isScopedPrefix = alias.prefix && aliasSegments.length === 1 && alias.specifier.startsWith("@")
      const packageName = packageAlias.startsWith("@") ? aliasSegments.slice(0, 2).join("/") : aliasSegments[0]!
      bareReverseCandidates.push({
        alias,
        isRelativePrefix: alias.prefix && isRelativeSpecifier(alias.specifier),
        isScopedPrefix,
        packageAlias,
        packageName,
      })
    }
    return {
      absolutePrefixes,
      allPrefixes,
      bareReverseCandidates,
      exactByCanonical,
      exactBySpecifier,
      hasAbsoluteAlias,
      relativeExact,
      relativePrefixes,
    }
  })
  const resolvedBareAliasPaths = new Map<string, Promise<ResolvedBareAliasPaths | undefined>>()
  return {
    name: "vitehub-resolved-alias",
    async resolveId(source, importer, extra) {
      if (extra.custom?.[skipResolvedAlias]) return
      const request: ResolveRequest = { custom: extra.custom, importer, isEntry: extra.isEntry, kind: extra.kind }
      const resolveWithContext = (specifier: string) => resolveFrom(this, specifier, request, workingDir, skipResolvedAlias)
      const resolveDir = importerDir(importer, workingDir)
      const index = await indexedAliases
      let match = pickFirstMatch(
        index.relativeExact.get(source),
        index.relativePrefixes.length ? index.relativePrefixes.find(alias => source.startsWith(alias.specifier)) : undefined,
      )
      let matchedAlias = match?.specifier
      let matchedSpecifier = match ? source : undefined
      const specifier = isRelativeSpecifier(source) ? resolve(resolveDir, source) : source
      const normalizedSpecifier = isAbsolute(specifier) ? normalizePathSeparators(resolve(specifier)) : specifier
      let canonicalSpecifier = normalizedSpecifier
      let canonicalized = false
      const canonicalizeSpecifier = async () => {
        if (!canonicalized) {
          canonicalSpecifier = await cachedRealpath(normalizedSpecifier, cache.realpaths)
          canonicalized = true
        }
        return canonicalSpecifier
      }
      match ||= pickFirstMatch(
        index.exactBySpecifier.get(normalizedSpecifier),
        index.allPrefixes.length ? index.allPrefixes.find(alias => normalizedSpecifier.startsWith(alias.specifier)) : undefined,
      )
      if (!match && isAbsolute(normalizedSpecifier) && index.hasAbsoluteAlias) {
        await canonicalizeSpecifier()
        match = pickFirstMatch(
          index.exactByCanonical.get(canonicalSpecifier),
          index.absolutePrefixes.length ? index.absolutePrefixes.find(alias => canonicalSpecifier.startsWith(alias.canonicalSpecifier)) : undefined,
        )
      }
      if (!match && index.bareReverseCandidates.length && (resolveEntryPackageAliases || !extra.isEntry) && isAbsolute(source)) {
        const hasNodeModules = normalizedSpecifier.includes("/node_modules/")
        const cacheable = !extra.custom || !Object.keys(extra.custom).length
        const candidates: Array<{ alias: ResolvedAliasEntry, resolution: Promise<ResolvedBareAliasPaths | undefined> }> = []
        for (const candidate of index.bareReverseCandidates) {
          const { alias, isRelativePrefix, isScopedPrefix, packageAlias } = candidate
          if (alias.prefix && !hasNodeModules && !isRelativePrefix) continue
          let packageName = candidate.packageName
          if (isScopedPrefix) {
            const scopeMarker = `/node_modules/${packageAlias}/`
            const scopeMarkerIndex = normalizedSpecifier.lastIndexOf(scopeMarker)
            const scopedPackage = scopeMarkerIndex === -1
              ? undefined
              : normalizedSpecifier.slice(scopeMarkerIndex + scopeMarker.length).split("/")[0]
            if (scopedPackage) packageName = `${packageAlias}/${scopedPackage}`
          }
          const packageMarkerIndex = hasNodeModules ? normalizedSpecifier.lastIndexOf(`/node_modules/${packageName}/`) : -1
          if (alias.prefix && packageMarkerIndex === -1 && !isRelativePrefix) continue
          const resolutionScope = packageMarkerIndex === -1
            ? ""
            : normalizedSpecifier.slice(0, packageMarkerIndex + `/node_modules/${packageName}/`.length)
          const cacheKey = isRelativePrefix
            ? `rel\0${alias.specifier}`
            : resolutionScope
              ? `scope\0${alias.specifier}\0${alias.prefix}\0${resolutionScope}\0${normalizedSpecifier}\0${importer}\0${extra.kind}\0${extra.isEntry}`
              : `bare\0${alias.specifier}\0${alias.prefix}\0${importer}\0${extra.kind}\0${extra.isEntry}`
          let resolution = cacheable ? resolvedBareAliasPaths.get(cacheKey) : undefined
          if (!resolution) {
            resolution = (async () => {
              let resolvedAliasPath: string
              if (isRelativePrefix) {
                resolvedAliasPath = normalizePathSeparators(resolve(aliasResolveDir, alias.specifier))
              }
              else if (resolutionScope) {
                const packageRelativePath = normalizedSpecifier.slice(resolutionScope.length)
                const compiled = await loadCompiledPackageExports(resolutionScope, cache.packageExports)
                if (!compiled) return
                if (!compiled.hasExports && !alias.prefix) {
                  const resolvedCandidate = await resolveWithContext(alias.specifier)
                  if (isFileResolution(resolvedCandidate) && normalizePathSeparators(resolve(resolvedCandidate.id)) === normalizedSpecifier) {
                    return { canonical: alias.specifier, normalized: alias.specifier, publicSpecifier: alias.specifier }
                  }
                  return
                }
                const matchingPublicSpecifiers = new Set<string>()
                for (const publicSpecifier of matchCompiledPackageExports(packageName, compiled, packageRelativePath)) {
                  const resolvedCandidate = await resolveWithContext(publicSpecifier)
                  if (!isFileResolution(resolvedCandidate)) continue
                  const candidatePath = normalizePathSeparators(resolve(resolvedCandidate.id))
                  if (candidatePath !== normalizedSpecifier) continue
                  matchingPublicSpecifiers.add(publicSpecifier)
                }
                if (matchingPublicSpecifiers.size === 1) {
                  const publicSpecifier = [...matchingPublicSpecifiers][0]!
                  if (alias.prefix ? publicSpecifier.startsWith(alias.specifier) : publicSpecifier === alias.specifier) {
                    return { canonical: publicSpecifier, normalized: publicSpecifier, publicSpecifier }
                  }
                }
                return
              }
              else {
                const resolvedAlias = await resolveWithContext(alias.specifier)
                if (!isFileResolution(resolvedAlias)) return
                resolvedAliasPath = normalizePathSeparators(resolve(resolvedAlias.id))
              }
              const canonicalAliasPath = await cachedRealpath(resolvedAliasPath, cache.realpaths)
              return {
                canonical: `${canonicalAliasPath}${alias.prefix && !canonicalAliasPath.endsWith("/") ? "/" : ""}`,
                normalized: `${resolvedAliasPath}${alias.prefix && !resolvedAliasPath.endsWith("/") ? "/" : ""}`,
              }
            })()
            if (cacheable) resolvedBareAliasPaths.set(cacheKey, resolution)
          }
          candidates.push({ alias, resolution })
        }
        await Promise.allSettled(candidates.map(candidate => candidate.resolution))
        for (const { alias, resolution } of candidates) {
          const paths = await resolution
          if (!paths) continue
          if (paths.publicSpecifier) {
            match = alias
            matchedAlias = alias.specifier
            matchedSpecifier = paths.publicSpecifier
            break
          }
          const normalizedMatch = alias.prefix
            ? normalizedSpecifier.startsWith(paths.normalized)
            : normalizedSpecifier === paths.normalized
          let canonicalMatch = false
          if (!normalizedMatch && paths.canonical !== paths.normalized) {
            await canonicalizeSpecifier()
            canonicalMatch = alias.prefix
              ? canonicalSpecifier.startsWith(paths.canonical)
              : canonicalSpecifier === paths.canonical
          }
          if (normalizedMatch || canonicalMatch) {
            match = alias
            matchedAlias = alias.prefix ? (canonicalMatch ? paths.canonical : paths.normalized) : alias.specifier
            matchedSpecifier = alias.prefix ? (canonicalMatch ? canonicalSpecifier : normalizedSpecifier) : alias.specifier
            break
          }
        }
      }
      matchedAlias ||= match && canonicalSpecifier.startsWith(match.canonicalSpecifier)
        ? match.canonicalSpecifier
        : match?.specifier
      matchedSpecifier ||= matchedAlias === match?.canonicalSpecifier ? canonicalSpecifier : normalizedSpecifier
      if (!match) return
      const target = match.prefix
        ? matchedSpecifier.replace(matchedAlias!.slice(0, -1), match.replacement.slice(0, -1))
        : matchedSpecifier.replace(matchedAlias!, match.replacement)
      if (!target) return
      const resolvedTarget = isRelativeSpecifier(target) ? resolve(aliasResolveDir, target) : target
      const resolved = await resolveWithContext(resolvedTarget)
      if (!resolved) this.error(`[vitehub] Could not resolve ${JSON.stringify(resolvedTarget)}, the alias of ${JSON.stringify(source)}.`)
      return resolved
    },
  }
}

function createViteAliasPlugin(aliases: BundleEsmEntryOptions["alias"], workingDir: string): Plugin | undefined {
  if (!Array.isArray(aliases)) return
  return {
    name: "vitehub-vite-alias",
    async resolveId(source, importer, extra) {
      if (extra.custom?.[resolvingViteAlias]) return
      const alias = aliases.find(({ find }) => {
        if (typeof find === "string") return source === find || source.startsWith(`${find}/`)
        find.lastIndex = 0
        return find.test(source)
      })
      if (!alias) return
      if (alias.customResolver) {
        this.error(`[vitehub] Deno Schedule output cannot stage the Vite alias ${JSON.stringify(source)} because it uses customResolver.`)
      }
      if (alias.find instanceof RegExp) alias.find.lastIndex = 0
      const replacement = typeof alias.find === "string"
        ? `${alias.replacement}${source.slice(alias.find.length)}`
        : source.replace(alias.find, alias.replacement)
      const resolved = await resolveFrom(this, replacement, { custom: extra.custom, importer, isEntry: extra.isEntry, kind: extra.kind }, workingDir, resolvingViteAlias)
      if (!resolved) this.error(`[vitehub] Could not resolve ${JSON.stringify(replacement)}, the alias of ${JSON.stringify(source)}.`)
      return resolved
    },
  }
}

function createViteRawPlugin(rootDir: string | undefined, frameworkRuntime: boolean, workingDir: string): Plugin {
  return {
    name: "vitehub-vite-raw",
    async resolveId(source, importer, extra) {
      if (source === markdownTemplateRuntimeSpecifier && importer?.startsWith(markdownTemplatePrefix)) {
        if (!frameworkRuntime) return fileURLToPath(import.meta.resolve(markdownTemplateRuntimeSpecifier))
        return await this.resolve("vite-hub/markdown-template", importer.slice(markdownTemplatePrefix.length), { custom: extra.custom, kind: extra.kind })
      }
      if (extra.custom?.[skipMarkdownTemplateResolve]) return
      const markdownTemplate = parseMarkdownTemplateRequest(source)
      const request = markdownTemplate ?? parseViteRawRequest(source)
      if (!request) return
      const specifier = await resolveViteRawSpecifier(request.path, rootDir)
      const resolved = await resolveFrom(this, specifier, { custom: extra.custom, importer, isEntry: extra.isEntry, kind: extra.kind }, workingDir, skipMarkdownTemplateResolve)
      if (!resolved) this.error(`[vitehub] Could not resolve ${JSON.stringify(specifier)}, imported as ${JSON.stringify(source)}.`)
      if (resolved.external) return { id: resolved.id, external: resolved.external }
      const resolvedId = resolved.id
      if (!isFileResolution(resolved)) {
        this.error(markdownTemplate
          ? `[vitehub] Markdown template fallback cannot load ${JSON.stringify(source)} from the virtual module ${JSON.stringify(resolvedId)}. Handle this template import in a caller plugin.`
          : `[vitehub] Vite raw fallback cannot load ${JSON.stringify(source)} from the virtual module ${JSON.stringify(resolvedId)}. Handle this raw import in a caller plugin.`)
      }
      return `${markdownTemplate ? markdownTemplatePrefix : viteRawPrefix}${resolvedId}`
    },
    async load(id) {
      if (id.startsWith(viteRawPrefix)) return { code: await readFile(id.slice(viteRawPrefix.length), "utf8"), moduleType: "text" }
      if (id.startsWith(markdownTemplatePrefix)) {
        return { code: renderMarkdownTemplateModule(await readFile(id.slice(markdownTemplatePrefix.length), "utf8")), moduleType: "js" }
      }
    },
  }
}

export function createFileUrlPlugin(): Plugin {
  return {
    name: "vitehub-file-url",
    resolveId: {
      filter: { id: /^file:/ },
      async handler(source, importer, extra) {
        if (!source.startsWith("file:")) return
        const options = { custom: extra.custom, isEntry: extra.isEntry, kind: extra.kind, skipSelf: true }
        const resolved = await this.resolve(source, importer, options)
        if (resolved) return resolved
        const suffix = source.match(/[?#].*$/s)?.[0] ?? ""
        return await this.resolve(fileURLToPath(source) + suffix, importer, options)
      },
    },
  }
}

function createWasmModulePlugin(outdir: string, workingDir: string, copy: boolean): Plugin {
  return {
    name: "vitehub-wasm-module",
    async resolveId(source, importer, extra) {
      const explicitModule = source.endsWith(".wasm?module")
      if (!explicitModule && (!copy || !source.endsWith(".wasm") || extra.custom?.[skipMarkdownTemplateResolve])) return
      const path = explicitModule ? source.slice(0, -"?module".length) : source
      const resolved = await this.resolve(path, importerFor(importer, workingDir), { custom: extra.custom, isEntry: extra.isEntry, kind: extra.kind, skipSelf: true })
      if (!explicitModule && (!isFileResolution(resolved) || !resolved.id.endsWith(".wasm"))) return resolved ?? undefined
      if (!isFileResolution(resolved)) this.error(`[vitehub] Could not resolve ${JSON.stringify(source)}.`)
      if (!copy) return resolved.id
      const bytes = await readFile(resolved.id)
      const name = `${basename(resolved.id, ".wasm")}-${createHash("sha256").update(bytes).digest("hex").slice(0, 8)}.wasm`
      await mkdir(outdir, { recursive: true })
      await copyFile(resolved.id, join(outdir, name))
      return { id: `./${name}`, external: true }
    },
  }
}

function createExternalPackagesPlugin(): Plugin {
  return {
    name: "vitehub-external-packages",
    async resolveId(source, importer, extra) {
      if (source.startsWith("npm:") || source.startsWith("jsr:")) return { id: source, external: true }
      if (source.startsWith("#")) {
        return await this.resolve(source, importer, { custom: extra.custom, kind: extra.kind }) ?? { id: source, external: true }
      }
      if (isBareSpecifier(source) && !isBuiltin(source)) return { id: source, external: true }
    },
  }
}

function hasImportRejectionHandler(importNode: Node, parents: WeakMap<Node, Node>): boolean {
  let expression = importNode
  let parent = parents.get(expression)
  while (parent?.type === "MemberExpression" && parent.object === expression) {
    const call = parents.get(parent)
    if (call?.type !== "CallExpression" || call.callee !== parent) break
    const method = parent.property.type === "Identifier" && !parent.computed ? parent.property.name
      : parent.property.type === "Literal" ? parent.property.value : undefined
    const handler = call.arguments[method === "then" ? 1 : 0]
    if ((method === "then" || method === "catch") && handler && handler.type !== "SpreadElement") {
      if (handler.type !== "Literal" && !(handler.type === "Identifier" && handler.name === "undefined")) return true
    }
    if (method !== "then" && method !== "finally") break
    expression = call
    parent = parents.get(expression)
  }
  if (parent?.type !== "AwaitExpression") return false
  for (let child: Node = parent, ancestor = parents.get(child); ancestor; ancestor = parents.get(child)) {
    if (ancestor.type === "TryStatement" && ancestor.block === child && ancestor.handler) return true
    if (ancestor.type === "ArrowFunctionExpression" || ancestor.type === "FunctionExpression" || ancestor.type === "FunctionDeclaration") break
    child = ancestor
  }
  return false
}

let viteParseSyncPromise: Promise<typeof import("vite")["parseSync"]> | undefined

function loadParseSync(): Promise<typeof import("vite")["parseSync"]> {
  return viteParseSyncPromise ??= import("vite").then(module => module.parseSync)
}

function createOptionalImportPlugin(): Plugin {
  const prefix = "\0vitehub-optional-import:"
  return {
    name: "vitehub-optional-import",
    resolveId(source) {
      if (source.startsWith(prefix)) return { id: source.slice(prefix.length), external: "absolute" }
    },
    transform: {
      order: "post",
      filter: { code: /\bimport\s*(?:\(|\/)/ },
      async handler(code, id) {
        const parseSync = await loadParseSync()
        const module = parseSync(id, code, { lang: moduleLanguage(id), preserveParens: false, sourceType: "module" })
        if (module.errors.length) return
        const parents = new WeakMap<Node, Node>()
        const handled: { source: string, start: number, end: number }[] = []
        walk(module.program, (node, parent) => {
          if (parent) parents.set(node, parent)
          if (node.type !== "ImportExpression" || node.source.type !== "Literal" || typeof node.source.value !== "string") return
          if (hasImportRejectionHandler(node, parents)) handled.push({ source: node.source.value, start: node.source.start, end: node.source.end })
        })
        if (!handled.length) return
        const resolved = await Promise.all(handled.map(({ source }) => this.resolve(source, id, { kind: "dynamic-import" })))
        for (const [index, { source, start, end }] of [...handled.entries()].reverse()) {
          if (!resolved[index]) code = code.slice(0, start) + JSON.stringify(prefix + source) + code.slice(end)
        }
        return code
      },
    },
  }
}

function createExternalMatcher(patterns: string[] | undefined): ((id: string) => boolean) | undefined {
  if (!patterns?.length) return
  const matchers = patterns.map((pattern) => {
    if (pattern.includes("*")) {
      const expression = new RegExp(`^${pattern.split("*").map(escapeRegExp).join(".*")}$`)
      return (id: string) => expression.test(id)
    }
    return isBareSpecifier(pattern)
      ? (id: string) => id === pattern || id.startsWith(`${pattern}/`)
      : (id: string) => id === pattern
  })
  return id => matchers.some(matches => matches(id))
}

function findUnusedChunkModules(chunks: Rolldown.OutputChunk[]): Set<string> {
  const used = new Set(chunks.filter(chunk => chunk.isEntry))
  for (const chunk of used) {
    for (const other of chunks) {
      if (!used.has(other) && chunk.code.includes(other.fileName)) used.add(other)
    }
  }
  return new Set(chunks.filter(chunk => !used.has(chunk)).flatMap(chunk => chunk.moduleIds))
}

function createEmptyModulesPlugin(ids: Set<string>): Plugin {
  return {
    name: "vitehub-empty-unused-chunks",
    load(id) {
      if (ids.has(id)) return { code: "", moduleSideEffects: false, moduleType: "js" }
    },
  }
}

export async function bundleEsmEntry(
  entryFile: string,
  outfile: string,
  options: BundleEsmEntryOptions = {},
): Promise<void> {
  const { rolldown } = await importRolldown()
  options.signal?.throwIfAborted()
  const format = options.format || "esm"
  const platform = options.platform || "neutral"
  const workingDir = options.workingDir ?? process.cwd()
  const aliasSpecifiers = Array.isArray(options.alias)
    ? options.alias.flatMap(alias => typeof alias.find === "string" ? [alias.find] : [])
    : Object.keys(options.alias || {})
  const frameworkRuntime = aliasSpecifiers.some(specifier => specifier === "vite-hub" || specifier.startsWith("vite-hub/"))
  let hasDynamicImport = false
  const plugins: Plugin[] = [{
    name: "vitehub-track-dynamic-import",
    resolveId(_source, _importer, extra) {
      if (extra.kind === "dynamic-import") hasDynamicImport = true
    },
  }]
  plugins.push(createWasmModulePlugin(dirname(outfile), workingDir, platform !== "node"))
  const resolvedAliasPlugin = createResolvedAliasPlugin(
    Array.isArray(options.alias) ? undefined : options.alias,
    options.workingDir ?? options.rootDir ?? process.cwd(),
    workingDir,
    options.resolveEntryPackageAliases,
  )
  if (resolvedAliasPlugin) plugins.push(resolvedAliasPlugin)
  plugins.push(...(options.plugins ?? []), createFileUrlPlugin())
  const viteAliasPlugin = createViteAliasPlugin(options.alias, workingDir)
  if (viteAliasPlugin) plugins.push(viteAliasPlugin)
  plugins.push(createViteRawPlugin(options.rootDir, frameworkRuntime, workingDir))
  if (options.packages === "external") plugins.push(createExternalPackagesPlugin())
  plugins.push(createOptionalImportPlugin())
  const isExternal = createExternalMatcher(options.external)
  const minify = options.minifyIdentifiers || options.minifySyntax || options.minifyWhitespace
    ? {
        compress: options.minifySyntax ?? false,
        mangle: options.minifyIdentifiers ? { toplevel: true } : false,
        codegen: { removeWhitespace: options.minifyWhitespace ?? false },
      }
    : false
  const probeMinify = options.minifyIdentifiers || options.minifyWhitespace
    ? options.minifySyntax
      ? { compress: true, mangle: false, codegen: { removeWhitespace: false } }
      : false
    : minify
  const banner = [
    options.banner,
    ...(format === "esm" && platform === "node" ? [
      "if (globalThis.process?.getBuiltinModule && import.meta.url) {",
      '  globalThis.require = globalThis.process.getBuiltinModule("node:module").createRequire(import.meta.url);',
      '  globalThis.__filename = globalThis.process.getBuiltinModule("node:url").fileURLToPath(import.meta.url);',
      '  globalThis.__dirname = globalThis.process.getBuiltinModule("node:path").dirname(globalThis.__filename);',
      "}",
    ] : []),
  ].filter(Boolean).join("\n")

  const build = (extraPlugins: Plugin[] = [], shimMissingExports = false) => rolldown({
    cwd: workingDir,
    external: isExternal ? id => isExternal(id) : undefined,
    input: entryFile,
    onLog(level, log) {
      if (log.code === "UNRESOLVED_IMPORT") throw Object.assign(new Error(log.message), { code: log.code })
    },
    moduleTypes: platform === "node" ? { ".wasm": "binary" } : undefined,
    platform,
    plugins: [...extraPlugins, ...plugins],
    resolve: {
      conditionNames: options.conditions ?? (platform === "node" ? ["node"] : undefined),
      extensions: options.extensions,
      mainFields: options.mainFields ?? (platform === "neutral" ? ["module", "main"] : undefined),
      symlinks: !options.preserveSymlinks,
    },
    shimMissingExports,
    transform: { define: options.define, target: "es2022" },
    tsconfig: options.tsconfig ?? true,
  })
  const generate = async (bundle: Rolldown.RolldownBuild, codeSplitting: boolean, minifyOptions: typeof minify) => (await bundle.generate({
    banner: banner || undefined,
    chunkFileNames: codeSplitting ? "chunk-[hash].js" : undefined,
    codeSplitting,
    format,
    keepNames: options.keepNames ?? Boolean(options.minifySyntax || options.minifyIdentifiers),
    minify: minifyOptions,
    polyfillRequire: !(format === "esm" && platform === "node"),
    sourcemap: false,
  })).output

  let bundle = await build()
  let output: Rolldown.RolldownOutput["output"]
  try {
    const initialMinify = hasDynamicImport ? probeMinify : minify
    output = await generate(bundle, true, initialMinify)
    const chunks = output.filter(file => file.type === "chunk")
    if (chunks.length > 1 || chunks.some(chunk => chunk.dynamicImports.includes(chunk.fileName))) {
      options.signal?.throwIfAborted()
      const unusedModules = findUnusedChunkModules(chunks)
      if (unusedModules.size) {
        await bundle.close()
        bundle = await build([createEmptyModulesPlugin(unusedModules)], true)
      }
      output = await generate(bundle, false, minify)
    }
    else if (initialMinify !== minify) {
      options.signal?.throwIfAborted()
      output = await generate(bundle, false, minify)
    }
  }
  finally {
    await bundle.close()
  }
  options.signal?.throwIfAborted()
  const chunk = output.find((file): file is Rolldown.OutputChunk => file.type === "chunk" && file.isEntry)!
  await mkdir(dirname(outfile), { recursive: true })
  await writeFile(outfile, chunk.code, { signal: options.signal })
  options.signal?.throwIfAborted()
}
