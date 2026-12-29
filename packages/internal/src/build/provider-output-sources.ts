import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs"
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import type { Rolldown } from "vite"

import { createImportPath } from "./paths.ts"
import { createResolvedAliasCache, createResolvedAliasPlugin, importRolldown } from "./rolldown.ts"
import { copyRetainedSourceTree, isPublishedPackagePath, publishedPackagePaths, runBounded, unlessGone } from "./runtime-package-files.ts"
import { maskLiterals, scanModule, walk } from "./scan-module.ts"
import { isPathInside } from "../paths.ts"

export { removeProviderOutputArtifactDir, replaceProviderOutputDir } from "./provider-output-directory.ts"

interface RetainProviderOutputSourcesOptions {
  aliases?: Record<string, string>
  artifactDir: string
  paths?: string[]
  roots: string[]
}

interface RetainedProviderOutputSources {
  resolve: (path: string) => string
}

interface ProviderOutputSourceDestination {
  files: string[]
  runtimeSourcesDir: string
  sourcesDir: string
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/** Rewrites retained source paths after their snapshot is published to a durable generated directory. */
export function rewriteRetainedProviderSourcePaths(
  contents: string,
  retainedSourcesDir: string,
  publishedSourcesDir: string,
  importers?: { published: string, retained: string },
): string {
  const serializedRetainedSourcesDir = JSON.stringify(retainedSourcesDir).slice(1, -1)
  const retainedUrl = pathToFileURL(retainedSourcesDir).href
  const importerPrefix = importers ? `${createImportPath(importers.retained, retainedSourcesDir)}/` : undefined
  if (!contents.includes(retainedSourcesDir)
    && !contents.includes(serializedRetainedSourcesDir)
    && !contents.includes(retainedUrl)
    && (!importerPrefix || !contents.includes(importerPrefix))) {
    return contents
  }
  const serializedPublishedSourcesDir = JSON.stringify(publishedSourcesDir).slice(1, -1)
  const publishedSeparator = publishedSourcesDir.includes("\\") && !publishedSourcesDir.includes("/") ? "\\" : "/"
  const serializedPublishedSeparator = publishedSeparator === "\\" ? "\\\\" : "/"
  const serializedPath = new RegExp(`${escapeRegExp(serializedRetainedSourcesDir)}((?:(?:\\\\\\\\|/)[^"\\\\/]*)+)`, "g")
  const normalizedContents = contents.replace(serializedPath, (_matched, suffix: string) => {
    const normalizedSuffix = suffix.replaceAll("\\\\", serializedPublishedSeparator).replaceAll("/", serializedPublishedSeparator)
    return `${serializedPublishedSourcesDir}${normalizedSuffix}`
  })
  const replacements: Array<readonly [string, string]> = [
    [`${retainedUrl}/`, `${pathToFileURL(publishedSourcesDir).href}/`],
    [`${serializedRetainedSourcesDir}\\\\`, `${serializedPublishedSourcesDir}${serializedPublishedSeparator}`],
    [`${serializedRetainedSourcesDir}/`, `${serializedPublishedSourcesDir}${serializedPublishedSeparator}`],
    [`${retainedSourcesDir}\\`, `${publishedSourcesDir}${publishedSeparator}`],
    [`${retainedSourcesDir}/`, `${publishedSourcesDir}${publishedSeparator}`],
  ]
  if (importerPrefix && importers) {
    replacements.push([
      importerPrefix,
      `${createImportPath(importers.published, publishedSourcesDir)}/`,
    ])
  }
  return replacements.reduce((rewritten, [source, destination]) => rewritten.replaceAll(source, destination), normalizedContents)
}

/** Repoints retained-tree symlinks at the matching paths in their durable published tree. */
export async function rebasePublishedProviderSourceLinks(
  stagedSourcesDir: string,
  retainedSourcesDir: string,
  publishedSourcesDir: string,
): Promise<void> {
  const visit = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true })
    await Promise.all(entries.map(async (entry) => {
      const path = resolve(directory, entry.name)
      if (entry.isDirectory()) {
        await visit(path)
        return
      }
      if (!entry.isSymbolicLink()) return
      const link = await readlink(path)
      const retainedTarget = resolve(dirname(path), link)
      if (!isPathInside(retainedSourcesDir, retainedTarget)) return
      const target = resolve(publishedSourcesDir, relative(retainedSourcesDir, retainedTarget))
      const publishedLink = resolve(publishedSourcesDir, relative(stagedSourcesDir, path))
      const targetType = await stat(retainedTarget).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined
        throw error
      })
      if (!targetType) return
      const type = targetType.isDirectory() ? (process.platform === "win32" ? "junction" : "dir") : "file"
      const rebasedLink = type === "junction" ? target : relative(dirname(publishedLink), target) || "."
      await rm(path, { force: true, recursive: true })
      await symlink(rebasedLink, path, type)
    }))
  }
  await visit(stagedSourcesDir)
}

function referencedProviderSourcePaths(contents: string, publishedSourcesDir: string): string[] {
  const publishedUrl = pathToFileURL(publishedSourcesDir).href
  const serializedDir = JSON.stringify(publishedSourcesDir).slice(1, -1)
  if (!contents.includes(publishedSourcesDir) && !contents.includes(publishedUrl) && !contents.includes(serializedDir)) return []
  const prefixes = [
    { decode: (path: string) => path, prefix: publishedSourcesDir },
    { decode: (path: string) => decodeURIComponent(path.split(/[?#]/, 1)[0]!), prefix: publishedUrl },
  ]
  const literals: string[] = []
  walk(scanModule(contents).program, (node) => {
    if (node.type === "Literal" && typeof node.value === "string") literals.push(node.value)
    if (node.type === "TemplateLiteral") {
      const prefix = node.quasis[0]?.value.cooked
      if (prefix !== null && prefix !== undefined) literals.push(prefix)
    }
  })
  const references = new Set<string>()
  for (const literal of literals) {
    for (const { decode, prefix } of prefixes) {
      for (let index = literal.indexOf(prefix); index !== -1; index = literal.indexOf(prefix, index + prefix.length)) {
        const suffix = literal.slice(index + prefix.length)
        if (suffix && !/^[\\/]/.test(suffix)) continue
        const reference = resolve(publishedSourcesDir, ...decode(suffix).split(/[\\/]+/).filter(Boolean))
        if (isPathInside(publishedSourcesDir, reference) && existsSync(reference)) references.add(reference)
      }
    }
  }
  return [...references].filter(reference => ![...references].some(parent => parent !== reference && isPathInside(parent, reference)))
}

const localSecretFile = /^(?:\.env|\.dev\.vars)(?:\..*)?$|^\.(?:netrc|npmrc|wrangler)$/

function isLocalSecretFile(path: string): boolean {
  return localSecretFile.test(basename(path))
}

/**
 * Copies the durable generated sources that deployment files name into deployment artifacts and rewrites their
 * serialized runtime location. The deployment files are complete bundles, so a source that they do not name is not
 * copied: the retained snapshot holds the whole project root, with local files that must not be deployed.
 */
export async function publishProviderSourcesToDeploymentOutputs(options: {
  destinations: ProviderOutputSourceDestination[]
  publishedSourcesDir: string
  signal?: AbortSignal
}): Promise<void> {
  await Promise.all(options.destinations.map(async (destination) => {
    options.signal?.throwIfAborted()
    await rm(destination.sourcesDir, { force: true, recursive: true })
    if (!existsSync(options.publishedSourcesDir)) return
    const files = await Promise.all(destination.files.map(async file => ({ contents: await readFile(file, "utf8"), file })))
    const references = new Set(files.flatMap(({ contents }) => referencedProviderSourcePaths(contents, options.publishedSourcesDir)))
    for (const reference of references) {
      const target = resolve(destination.sourcesDir, relative(options.publishedSourcesDir, reference))
      await mkdir(dirname(target), { recursive: true })
      await cp(reference, target, { filter: source => !isLocalSecretFile(source), recursive: true })
    }
    if (existsSync(destination.sourcesDir)) {
      await rebasePublishedProviderSourceLinks(destination.sourcesDir, options.publishedSourcesDir, destination.sourcesDir)
    }
    await Promise.all(files.map(async ({ contents, file }) => {
      const rewritten = rewriteRetainedProviderSourcePaths(contents, options.publishedSourcesDir, destination.runtimeSourcesDir)
      if (rewritten !== contents) await writeFile(file, rewritten, { encoding: "utf8", signal: options.signal })
    }))
    options.signal?.throwIfAborted()
  }))
}

async function rebaseCapturedAbsoluteSourceLinks(
  stagedSourcesDir: string,
  sourceRoot: string,
  publishedSourcesDir: string,
): Promise<void> {
  const visit = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true })
    await Promise.all(entries.map(async (entry) => {
      const path = resolve(directory, entry.name)
      if (entry.isDirectory()) {
        await visit(path)
        return
      }
      if (!entry.isSymbolicLink()) return
      const link = await readlink(path)
      if (!isAbsolute(link) || !isPathInside(sourceRoot, link)) return
      const target = resolve(stagedSourcesDir, relative(sourceRoot, link))
      const publishedTarget = resolve(publishedSourcesDir, relative(sourceRoot, link))
      const targetType = await stat(target).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined
        throw error
      })
      if (!targetType) return
      const type = targetType.isDirectory() ? (process.platform === "win32" ? "junction" : "dir") : "file"
      const rebasedLink = type === "junction" ? publishedTarget : relative(dirname(path), target) || "."
      await rm(path, { force: true, recursive: true })
      await symlink(rebasedLink, path, type)
    }))
  }
  await visit(stagedSourcesDir)
}

/** Rewrites both sides of absolute aliases and retains the original key for imports that still use it. */
export function retainProviderOutputAliases(
  aliases: Record<string, string>,
  retainedSources: RetainedProviderOutputSources,
): Record<string, string> {
  const retainedAliases: Record<string, string> = Object.create(null)
  const retain = (specifier: string, target: string): void => {
    if (!Object.hasOwn(retainedAliases, specifier)) retainedAliases[specifier] = target
  }
  for (const [specifier, target] of Object.entries(aliases)) {
    const retainedSpecifier = retainedSources.resolve(specifier)
    const retainedTarget = retainedSources.resolve(target)
    retain(specifier, retainedTarget)
    if (retainedSpecifier !== specifier) retain(retainedSpecifier, retainedTarget)
  }
  return retainedAliases
}

const ignoredSourceDirectories = new Set([
  ".git",
  ".netlify",
  ".nuxt",
  ".output",
  ".vercel",
  ".vitehub",
  ".vitest-tmp",
  "coverage",
  "dist",
  "node_modules",
])

const ignoredGeneratedDirectories = new Set([".vitehub", ".vitest-tmp"])

function crossesIgnoredDirectory(parent: string, child: string): boolean {
  return relative(parent, child).split(sep).some(segment => ignoredSourceDirectories.has(segment) || ignoredGeneratedDirectories.has(segment))
}

function isTransientSourceDirectory(path: string): boolean {
  return basename(path).startsWith(".drizzle-generate-")
}

function createDependencySourceCheck(roots: readonly string[]): (path: string) => boolean {
  const namedPackages = new Map<string, boolean>()
  const isNamedPackage = (directory: string): boolean => {
    let named = namedPackages.get(directory)
    if (named === undefined) {
      try {
        const manifest: unknown = JSON.parse(readFileSync(resolve(directory, "package.json"), "utf8"))
        named = typeof manifest === "object" && manifest !== null && "name" in manifest && typeof manifest.name === "string"
      }
      catch {
        named = false
      }
      namedPackages.set(directory, named)
    }
    return named
  }
  return (path) => {
    let directory = path
    while (!isNamedPackage(directory)) {
      const parent = dirname(directory)
      if (parent === directory) return false
      directory = parent
    }
    const root = roots.find(root => isPathInside(root, directory))
    if (root) return relative(root, directory).split(sep).includes("node_modules")
    return !roots.some(root => isPathInside(directory, root))
  }
}

/**
 * Lists the absolute alias specifiers and targets that Provider Output must retain.
 * A dependency stays in place: the build does not change it, and a retained copy
 * copies, traces, and publishes the whole package again for every generation.
 */
export function providerOutputAliasSources(aliases: Record<string, string>, roots: readonly string[]): string[] {
  const isDependencySource = createDependencySourceCheck(roots.map(root => resolve(root)))
  return [...Object.keys(aliases), ...Object.values(aliases)]
    .filter(path => isAbsolute(path) && !isDependencySource(resolve(path)))
}

function packageRoot(file: string): string {
  let current = statSync(file).isDirectory() ? file : dirname(file)
  while (true) {
    if (existsSync(resolve(current, "package.json"))) return current
    const parent = dirname(current)
    if (parent === current) return statSync(file).isDirectory() ? file : dirname(file)
    current = parent
  }
}

function boundSourceRootOutsideTemporaryStaging(root: string, source: string): string {
  if (!isPathInside(root, resolve(tmpdir()))) return root
  return statSync(source).isDirectory() ? source : dirname(source)
}

function dependencyRoots(root: string): string[] {
  const resolvedRoot = realpathSync(root)
  const roots: string[] = []
  let current = resolvedRoot
  while (current !== dirname(current)) {
    const nested = resolve(current, "node_modules")
    if (existsSync(nested)) roots.push(nested)
    if (basename(current) === "node_modules") {
      roots.push(current)
      break
    }
    current = dirname(current)
  }
  return [...new Set(roots)]
}

async function linkDependencies(
  source: string,
  target: string,
  resolveLinkTarget: (source: string) => string,
): Promise<void> {
  const entries = await unlessGone(() => readdir(source, { withFileTypes: true }))
  if (!entries) return
  await mkdir(target, { recursive: true })
  const scopedDirs: Array<{ source: string, target: string }> = []
  const candidates: Array<{ source: string, target: string }> = []
  for (const entry of entries) {
    if (entry.name === ".bin" || entry.name === ".pnpm") continue
    const sourceEntry = resolve(source, entry.name)
    const targetEntry = resolve(target, entry.name)
    if (entry.name.startsWith("@")) {
      if (entry.isDirectory()) {
        scopedDirs.push({ source: sourceEntry, target: targetEntry })
        continue
      }
      if (!entry.isSymbolicLink() && !entry.isFile()) {
        const sourceType = await unlessGone(() => lstat(sourceEntry))
        if (!sourceType) continue
        if (sourceType.isDirectory()) {
          scopedDirs.push({ source: sourceEntry, target: targetEntry })
          continue
        }
      }
    }
    if (entry.isFile()) continue
    candidates.push({ source: sourceEntry, target: targetEntry })
  }
  await runBounded(candidates, 16, async ({ source: sourceEntry, target: targetEntry }) => {
    if (existsSync(targetEntry)) return
    const resolvedSourceEntry = await unlessGone(() => realpath(sourceEntry))
    if (!resolvedSourceEntry || !(await unlessGone(() => stat(resolvedSourceEntry)))?.isDirectory()) return
    try {
      await symlink(resolveLinkTarget(resolvedSourceEntry), targetEntry, process.platform === "win32" ? "junction" : "dir")
    }
    catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST") return
      throw error
    }
  })
  await runBounded(scopedDirs, 4, scoped => linkDependencies(scoped.source, scoped.target, resolveLinkTarget))
}

function sourceClosureRoot(root: string): string {
  let current = root
  while (true) {
    if (existsSync(resolve(current, ".git")) || existsSync(resolve(current, "pnpm-workspace.yaml"))) return current
    const parent = dirname(current)
    if (parent === current) return root
    current = parent
  }
}

function commonSourceRoot(root: string, paths: Iterable<string>): string {
  let common = root
  for (const path of paths) {
    while (!isPathInside(common, path)) {
      const parent = dirname(common)
      if (parent === common) return common
      common = parent
    }
  }
  return common
}

const traceableSourceExtensions = new Set([".cjs", ".cts", ".js", ".jsx", ".mjs", ".mts", ".ts", ".tsx"])

type RuntimeModuleRequestKind = "dynamic-import" | "require-call" | "require-resolve"

interface RuntimeModuleRequest {
  kind: RuntimeModuleRequestKind
  resolveFrom?: string
  specifier: string
}

function resolveComputedModuleSource(file: string, specifier: string, resolveFrom = file): string | undefined {
  try {
    const imported = createRequire(resolveFrom).resolve(specifier)
    return existsSync(imported) ? imported : undefined
  }
  catch {
    return undefined
  }
}

function matchingDelimiter(masked: string, open: number): number | undefined {
  let depth = 0
  for (let index = open; index < masked.length; index++) {
    const char = masked[index]
    if (char === "(" || char === "[" || char === "{") depth++
    else if ((char === ")" || char === "]" || char === "}") && --depth === 0) return index
  }
}

function splitTopLevel(source: string, masked: string, start: number, end: number): string[] {
  const parts: string[] = []
  let depth = 0
  let partStart = start
  for (let index = start; index < end; index++) {
    const char = masked[index]
    if (char === "(" || char === "[" || char === "{") depth++
    else if (char === ")" || char === "]" || char === "}") depth--
    else if (char === "," && depth === 0) {
      parts.push(source.slice(partStart, index).trim())
      partStart = index + 1
    }
  }
  parts.push(source.slice(partStart, end).trim())
  return parts
}

function traceComputedModuleSources(
  file: string,
  source: string,
  onRuntimePackageRequest?: (request: RuntimeModuleRequest) => void,
): string[] {
  const masked = maskLiterals(scanModule(source, file))
  const bindings = new Map<string, string>()
  const declarations = /\b(?:const|let|var)\s+([A-Z_$][\w$]*)\s*=\s*([`"'])(.*?)\2/gis
  for (const match of source.matchAll(declarations)) {
    const quoteOffset = match[0].indexOf(match[2]!)
    if (!/\b(?:const|let|var)\s+[A-Z_$][\w$]*\s*=\s*$/i.test(masked.slice(match.index, match.index + quoteOffset))) continue
    if (match[2] === "`" && match[3]!.includes("${")) continue
    bindings.set(match[1]!, match[3]!)
  }
  const createRequireNames = new Set(["createRequire"])
  const namedImports = /\bimport\s+(?:[A-Z_$][\w$]*\s*,\s*)?\{([^}]*)\}\s*from\s*([`"'])(?:node:)?module\2/gis
  for (const match of source.matchAll(namedImports)) {
    for (const specifier of match[1]!.split(",")) {
      const binding = /^\s*createRequire(?:\s+as\s+([A-Z_$][\w$]*))?\s*$/i.exec(specifier)?.[1]
      if (binding) createRequireNames.add(binding)
    }
  }
  const destructuredRequires = /\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*require\s*\(\s*([`"'])(?:node:)?module\2\s*\)/gis
  for (const match of source.matchAll(destructuredRequires)) {
    for (const property of match[1]!.split(",")) {
      const binding = /^\s*createRequire(?:\s*:\s*([A-Z_$][\w$]*))?\s*$/i.exec(property)?.[1]
      if (binding) createRequireNames.add(binding)
    }
  }
  const createRequireNamespaceNames = new Set<string>()
  const defaultImports = /\bimport\s+([A-Z_$][\w$]*)\s*(?:,\s*(?:\{[^}]*\}|\*\s+as\s+[A-Z_$][\w$]*))?\s+from\s*([`"'])(?:node:)?module\2/gis
  for (const match of source.matchAll(defaultImports)) createRequireNamespaceNames.add(match[1]!)
  const namespaceImports = /\bimport\s*\*\s*as\s*([A-Z_$][\w$]*)\s*from\s*([`"'])(?:node:)?module\2/gis
  for (const match of source.matchAll(namespaceImports)) createRequireNamespaceNames.add(match[1]!)
  const namespaceRequires = /\b(?:const|let|var)\s+([A-Z_$][\w$]*)\s*=\s*require\s*\(\s*([`"'])(?:node:)?module\2\s*\)/gis
  for (const match of source.matchAll(namespaceRequires)) createRequireNamespaceNames.add(match[1]!)
  const isCreateRequireExpression = (expression: string): boolean => {
    const normalized = expression.replace(/\s/g, "")
    if (createRequireNames.has(normalized)) return true
    const namespace = /^([A-Z_$][\w$]*)\.createRequire$/i.exec(normalized)?.[1]
    return Boolean(namespace && createRequireNamespaceNames.has(namespace))
  }
  const staticModuleSpecifier = (expression: string): string | undefined => {
    const normalized = expression.trim()
    const binding = /^([A-Z_$][\w$]*)$/i.exec(normalized)?.[1]
    if (binding) return bindings.get(binding)
    const literal = /^([`"'])([\s\S]*)\1$/.exec(normalized)
    if (!literal || (literal[1] === "`" && literal[2]!.includes("${"))) return undefined
    return literal[2]!
  }
  const createRequireBase = (start: number, end: number): string => {
    const expression = source.slice(start, end)
    const normalized = expression.trim()
    if (normalized === "import.meta.url" || normalized === "__filename") return file
    const direct = staticModuleSpecifier(normalized)
    if (direct) return direct
    const newUrl = /^new\s+URL\s*\(/i.exec(normalized)
    if (!newUrl) return file
    const openParen = start + expression.indexOf(normalized) + normalized.indexOf("(", newUrl.index)
    const closeParen = matchingDelimiter(masked, openParen)
    if (closeParen === undefined || closeParen >= end || source.slice(closeParen + 1, end).trim()) return file
    const [relativeUrl, baseUrl] = splitTopLevel(source, masked, openParen + 1, closeParen)
    const relativePath = relativeUrl ? staticModuleSpecifier(relativeUrl) : undefined
    if (!relativePath || baseUrl?.replace(/\s/g, "") !== "import.meta.url") return file
    return fileURLToPath(new URL(relativePath, pathToFileURL(file)))
  }
  const boundRequireBases = new Map<string, string>()
  const boundRequireDeclarations = /\b(?:const|let|var)\s+([A-Z_$][\w$]*)\s*=\s*([A-Z_$][\w$]*(?:\s*\.\s*createRequire)?)\s*\(/gi
  for (const match of masked.matchAll(boundRequireDeclarations)) {
    if (!isCreateRequireExpression(match[2]!)) continue
    const openParen = match.index + match[0].lastIndexOf("(")
    const closeParen = matchingDelimiter(masked, openParen)
    const base = closeParen === undefined ? file : createRequireBase(openParen + 1, closeParen)
    boundRequireBases.set(match[1]!, base)
  }
  const boundResolveBases = new Map<string, string>()
  const recordBoundResolve = (properties: string, base: string): void => {
    const resolveBinding = properties
      .split(",")
      .map(property => /^\s*resolve(?:\s*:\s*([A-Z_$][\w$]*))?\s*$/i.exec(property))
      .find(Boolean)
    if (resolveBinding) boundResolveBases.set(resolveBinding[1] ?? "resolve", base)
  }
  const boundResolveDeclarations = /\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*([A-Z_$][\w$]*(?:\s*\.\s*createRequire)?)\s*\(/gi
  for (const match of masked.matchAll(boundResolveDeclarations)) {
    if (!isCreateRequireExpression(match[2]!)) continue
    const openParen = match.index + match[0].lastIndexOf("(")
    const closeParen = matchingDelimiter(masked, openParen)
    const base = closeParen === undefined ? file : createRequireBase(openParen + 1, closeParen)
    recordBoundResolve(match[1]!, base)
  }
  const boundRequireResolveDeclarations = /\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*([A-Z_$][\w$]*)\b/gi
  for (const match of masked.matchAll(boundRequireResolveDeclarations)) {
    const base = boundRequireBases.get(match[2]!)
    if (base) recordBoundResolve(match[1]!, base)
  }

  const paths: string[] = []
  const recordRequest = (specifier: string, kind: RuntimeModuleRequestKind, resolveFrom = file): void => {
    if (!specifier.startsWith(".") && !isAbsolute(specifier)) {
      onRuntimePackageRequest?.({ kind, resolveFrom, specifier })
      return
    }
    const imported = resolveComputedModuleSource(file, specifier, resolveFrom)
    if (imported) paths.push(imported)
  }
  const computedRequests = [
    { kind: "dynamic-import" as const, pattern: /\bimport\s*\(\s*([A-Z_$][\w$]*)\s*\)/gi },
    { kind: "require-call" as const, pattern: /\brequire\s*\(\s*([A-Z_$][\w$]*)\s*\)/gi },
    { kind: "dynamic-import" as const, pattern: /\bimport\s*\.\s*meta\s*\.\s*resolve\s*\(\s*([A-Z_$][\w$]*)\s*\)/gi },
    { kind: "require-resolve" as const, pattern: /\brequire\s*\.\s*resolve\s*\(\s*([A-Z_$][\w$]*)\s*\)/gi },
    { kind: "require-call" as const, pattern: /\bmodule\s*\.\s*require\s*\(\s*([A-Z_$][\w$]*)\s*\)/gi },
  ]
  for (const request of computedRequests) {
    for (const match of masked.matchAll(request.pattern)) {
      const specifier = bindings.get(match[1]!)
      if (specifier) recordRequest(specifier, request.kind)
    }
  }
  const createdRequests = /\b([A-Z_$][\w$]*(?:\s*\.\s*createRequire)?)\s*\(/gi
  for (const match of masked.matchAll(createdRequests)) {
    if (!isCreateRequireExpression(match[1]!)) continue
    const openParen = match.index + match[0].lastIndexOf("(")
    const closeParen = matchingDelimiter(masked, openParen)
    if (closeParen === undefined) continue
    const invocation = /^\s*(?:\.\s*resolve\s*)?\(/i.exec(masked.slice(closeParen + 1))
    if (!invocation) continue
    const invocationOpenParen = closeParen + 1 + invocation[0].lastIndexOf("(")
    const invocationCloseParen = matchingDelimiter(masked, invocationOpenParen)
    if (invocationCloseParen === undefined) continue
    const [target] = splitTopLevel(source, masked, invocationOpenParen + 1, invocationCloseParen)
    const specifier = target ? staticModuleSpecifier(target) : undefined
    if (specifier) {
      const kind = /\.\s*resolve/i.test(invocation[0]) ? "require-resolve" : "require-call"
      recordRequest(specifier, kind, createRequireBase(openParen + 1, closeParen))
    }
  }
  const boundComputedRequests = /\b([A-Z_$][\w$]*)\s*\(\s*([A-Z_$][\w$]*)\s*\)/gi
  for (const match of masked.matchAll(boundComputedRequests)) {
    const specifier = bindings.get(match[2]!)
    if (!specifier) continue
    const requireFrom = boundRequireBases.get(match[1]!)
    if (requireFrom) recordRequest(specifier, "require-call", requireFrom)
    const resolveFrom = boundResolveBases.get(match[1]!)
    if (resolveFrom) recordRequest(specifier, "require-resolve", resolveFrom)
  }
  const boundComputedResolveRequests = /\b([A-Z_$][\w$]*)\s*\.\s*resolve\s*\(\s*([A-Z_$][\w$]*)\s*\)/gi
  for (const match of masked.matchAll(boundComputedResolveRequests)) {
    const resolveFrom = boundRequireBases.get(match[1]!)
    if (!resolveFrom) continue
    const specifier = bindings.get(match[2]!)
    if (specifier) recordRequest(specifier, "require-resolve", resolveFrom)
  }
  const literalRequests = [
    {
      kind: "dynamic-import" as const,
      pattern: /\bimport\s*\.\s*meta\s*\.\s*resolve\s*\(\s*([`"'])(.*?)\1/gi,
      prefix: /\bimport\s*\.\s*meta\s*\.\s*resolve\s*\(\s*$/i,
    },
    {
      kind: "require-resolve" as const,
      pattern: /\brequire\s*\.\s*resolve\s*\(\s*([`"'])(.*?)\1/gi,
      prefix: /\brequire\s*\.\s*resolve\s*\(\s*$/i,
    },
    {
      kind: "require-call" as const,
      pattern: /\bmodule\s*\.\s*require\s*\(\s*([`"'])(.*?)\1/gi,
      prefix: /\bmodule\s*\.\s*require\s*\(\s*$/i,
    },
  ]
  for (const request of literalRequests) {
    for (const match of source.matchAll(request.pattern)) {
      const quoteOffset = match[0].indexOf(match[1]!)
      if (!request.prefix.test(masked.slice(match.index, match.index + quoteOffset))) continue
      const specifier = match[2]!
      if (match[1] === "`" && specifier.includes("${")) continue
      recordRequest(specifier, request.kind)
    }
  }
  const boundLiteralRequests = /\b([A-Z_$][\w$]*)\s*\(\s*([`"'])(.*?)\2/gis
  for (const match of source.matchAll(boundLiteralRequests)) {
    const requireFrom = boundRequireBases.get(match[1]!)
    const resolveFrom = boundResolveBases.get(match[1]!)
    if (!requireFrom && !resolveFrom) continue
    const quoteOffset = match[0].indexOf(match[2]!)
    if (!/\b[A-Z_$][\w$]*\s*\(\s*$/i.test(masked.slice(match.index, match.index + quoteOffset))) continue
    const specifier = match[3]!
    if (match[2] === "`" && specifier.includes("${")) continue
    if (requireFrom) recordRequest(specifier, "require-call", requireFrom)
    if (resolveFrom) recordRequest(specifier, "require-resolve", resolveFrom)
  }
  const boundLiteralResolveRequests = /\b([A-Z_$][\w$]*)\s*\.\s*resolve\s*\(\s*([`"'])(.*?)\2/gis
  for (const match of source.matchAll(boundLiteralResolveRequests)) {
    const resolveFrom = boundRequireBases.get(match[1]!)
    if (!resolveFrom) continue
    const quoteOffset = match[0].indexOf(match[2]!)
    if (!/\b[A-Z_$][\w$]*\s*\.\s*resolve\s*\(\s*$/i.test(masked.slice(match.index, match.index + quoteOffset))) continue
    const specifier = match[3]!
    if (match[2] === "`" && specifier.includes("${")) continue
    recordRequest(specifier, "require-resolve", resolveFrom)
  }
  return paths
}

async function traceImportedSources(paths: string[], root: string, configuredRoots: string[], aliases?: Record<string, string>): Promise<Set<string>> {
  const entries = paths.filter(path => traceableSourceExtensions.has(extname(path)))
  if (!entries.length) return new Set()
  const { rolldown } = await importRolldown()
  const resolvingTraceHint = "vitehubResolvingTraceHint"
  const physicalRoot = realpathSync(root)
  const aliasCache = createResolvedAliasCache()
  const sortedConfiguredRoots = [...configuredRoots].sort((left, right) => right.length - left.length)
  const traceBuildVariants = [
    { platform: "node" as const },
    { platform: "neutral" as const },
    { conditions: ["workerd", "worker", "browser", "default"], platform: "neutral" as const },
    { conditions: ["vitehub-hosted", "workerd", "worker", "browser", "default"], platform: "neutral" as const },
    { conditions: ["vitehub-hosted", "node", "default"], platform: "node" as const },
  ]
  const computedModuleSources = new Map<string, { paths: string[], requests: RuntimeModuleRequest[], source: string }>()
  const traceComputedModuleSourcesOnce = (file: string, source: string) => {
    const cached = computedModuleSources.get(file)
    if (cached?.source === source) return cached
    const requests: RuntimeModuleRequest[] = []
    const paths = traceComputedModuleSources(file, source, request => requests.push(request))
    const traced = { paths, requests, source }
    computedModuleSources.set(file, traced)
    return traced
  }
  try {
    const importedSources = new Set(entries)
    const scannedModuleRequestSources = new Set<string>()
    const tracedEntries = new Set<string>()
    let pendingEntries = entries
    while (pendingEntries.length) {
      const tracedBatch = pendingEntries
      pendingEntries = []
      for (const entry of tracedBatch) tracedEntries.add(entry)
      const queriedResourceSources = new Set<string>()
      const importedSourceHints = new Set<string>()
      const toRootSource = (path: string) => isPathInside(root, path)
        ? path
        : isPathInside(physicalRoot, path)
          ? resolve(root, relative(physicalRoot, path))
          : undefined
      const isProjectSource = (path: string | undefined): path is string => Boolean(path && existsSync(path)
        && !relative(root, path).split(sep).includes("node_modules"))
      const variantResults = await Promise.all(traceBuildVariants.map(async (variant): Promise<Set<string> | undefined> => {
        const inputs = new Set<string>()
        const tracePlugin: Rolldown.Plugin = {
          name: "vitehub-provider-vite-resource-query",
          async resolveId(source, importer, extra) {
            if (!importer || extra.custom?.[resolvingTraceHint]) return
            const resolveDir = isAbsolute(importer) ? dirname(importer) : root
            const hintOptions = { custom: { ...extra.custom, [resolvingTraceHint]: true }, kind: extra.kind }
            if (/^\.\.?\//.test(source)) {
              const relativeSource = resolve(resolveDir, source.split(/[?#]/, 1)[0]!)
              if (existsSync(relativeSource)) importedSourceHints.add(relativeSource)
            }
            else if (source.startsWith("#")) {
              const suffixOffset = source.slice(1).search(/[?#]/)
              const packageImport = suffixOffset === -1 ? source : source.slice(0, suffixOffset + 1)
              const resolution = await this.resolve(packageImport, importer, hintOptions)
              if (resolution && !resolution.external && isAbsolute(resolution.id) && existsSync(resolution.id)) importedSourceHints.add(resolution.id)
            }
            else if (/^[^./#]/.test(source)) {
              const suffixOffset = source.search(/[?#]/)
              const packageImport = suffixOffset === -1 ? source : source.slice(0, suffixOffset)
              const resolution = await this.resolve(packageImport, importer, hintOptions)
              const resolvedSource = resolution && !resolution.external && isAbsolute(resolution.id) ? toRootSource(resolution.id) : undefined
              if (isProjectSource(resolvedSource)) importedSourceHints.add(resolvedSource)
              return { id: source, external: true }
            }
            if (!/[?#]/.test(source)) return
            const resourcePath = source.split(/[?#]/, 1)[0]!
            let resourceSource: string | undefined
            if (resourcePath.startsWith("./") || resourcePath.startsWith("../")) {
              resourceSource = resolve(resolveDir, resourcePath)
            }
            else if (resourcePath.startsWith("/")) {
              const projectRoot = sortedConfiguredRoots
                .find(configuredRoot => isPathInside(configuredRoot, resolveDir)) ?? root
              const rootRelativePath = resourcePath.slice(1)
              const publicSource = resolve(projectRoot, "public", rootRelativePath)
              resourceSource = existsSync(publicSource) ? publicSource : resolve(projectRoot, rootRelativePath)
            }
            if (resourceSource && existsSync(resourceSource)) queriedResourceSources.add(resourceSource)
            return { id: source, external: true }
          },
          async load(id) {
            if (!isAbsolute(id)) return
            inputs.add(id)
            if (!/\.[cm]?[jt]sx?$/.test(id)) return
            const sourcePath = toRootSource(id)
            if (!sourcePath || relative(root, sourcePath).split(sep).includes("node_modules")) return
            const source = await readFile(id, "utf8").catch(() => undefined)
            if (!source) return
            const runtimeRequests = new Map<string, RuntimeModuleRequest>()
            for (const runtimeRequest of traceComputedModuleSourcesOnce(id, source).requests) {
              runtimeRequests.set(`${runtimeRequest.kind}\0${runtimeRequest.resolveFrom}\0${runtimeRequest.specifier}`, runtimeRequest)
            }
            await Promise.all([...runtimeRequests.values()].map(async (runtimeRequest) => {
              const resolution = await this.resolve(runtimeRequest.specifier, runtimeRequest.resolveFrom ?? id, {
                kind: runtimeRequest.kind === "dynamic-import" ? "dynamic-import" : "require-call",
                skipSelf: false,
              })
              const resolvedSource = resolution && !resolution.external && isAbsolute(resolution.id) ? toRootSource(resolution.id) : undefined
              if (isProjectSource(resolvedSource)) importedSourceHints.add(resolvedSource)
            }))
          },
        }
        try {
          const bundle = await rolldown({
            cwd: root,
            input: tracedBatch,
            onLog(_level, log) {
              if (log.code === "UNRESOLVED_IMPORT") throw Object.assign(new Error(log.message), { code: log.code })
            },
            platform: variant.platform,
            plugins: [createResolvedAliasPlugin(aliases, configuredRoots[0] ?? root, root, false, aliasCache), tracePlugin],
            resolve: { conditionNames: variant.conditions },
          })
          try {
            await bundle.generate({ format: "esm" })
          }
          finally {
            await bundle.close()
          }
          return inputs
        }
        catch {
          // A host variant that cannot bundle these entries adds nothing. The other variants still trace them.
        }
        return undefined
      }))
      const results = variantResults.filter((inputs): inputs is Set<string> => inputs !== undefined)
      for (const inputs of results) {
        for (const source of inputs) {
          importedSources.add(source)
          if (results.length === traceBuildVariants.length && results.every(variant => variant.has(source))) tracedEntries.add(source)
        }
      }
      for (const path of importedSourceHints) {
        importedSources.add(path)
        if (traceableSourceExtensions.has(extname(path)) && !tracedEntries.has(path)) pendingEntries.push(path)
      }
      for (const resourceSource of queriedResourceSources) {
        importedSources.add(resourceSource)
        if (traceableSourceExtensions.has(extname(resourceSource)) && !tracedEntries.has(resourceSource)) {
          pendingEntries.push(resourceSource)
        }
      }
      const moduleRequestSources = [...importedSources]
        .filter(path => traceableSourceExtensions.has(extname(path)) && !scannedModuleRequestSources.has(path))
      const moduleRequestSourceContents = await Promise.all(moduleRequestSources
        .map(async path => [path, await readFile(path, "utf8")] as const))
      for (const [file, source] of moduleRequestSourceContents) {
        scannedModuleRequestSources.add(file)
        for (const imported of traceComputedModuleSourcesOnce(file, source).paths) {
          importedSources.add(imported)
          if (traceableSourceExtensions.has(extname(imported))
            && !tracedEntries.has(imported)
            && !pendingEntries.includes(imported)) pendingEntries.push(imported)
        }
      }
    }
    return importedSources
  }
  catch {
    return new Set(entries)
  }
}

function symlinkSourcesForRequestedPath(root: string, path: string): string[] {
  const sources: string[] = []
  let current = path
  while (isPathInside(root, current)) {
    if (lstatSync(current).isSymbolicLink()) sources.push(current)
    if (current === root) break
    current = dirname(current)
  }
  return sources.reverse()
}

function packageMetadataSourcesForPath(root: string, path: string): string[] {
  const sources: string[] = []
  let current = statSync(path).isDirectory() ? path : dirname(path)
  while (isPathInside(root, current)) {
    const packageJson = resolve(current, "package.json")
    if (existsSync(packageJson)) sources.push(packageJson)
    if (current === root) break
    current = dirname(current)
  }
  return sources
}

function pnpmStorePackageRoot(root: string, source: string): string | undefined {
  const segments = relative(root, source).split(sep)
  let nodeModulesIndex = -1
  for (let index = segments.length - 2; index >= 0; index -= 1) {
    if (segments[index] === "node_modules" && segments[index + 1] === ".pnpm") {
      nodeModulesIndex = index
      break
    }
  }
  if (nodeModulesIndex === -1) return
  const packageName = segments[nodeModulesIndex + 2]
  return packageName ? resolve(root, ...segments.slice(0, nodeModulesIndex + 3)) : undefined
}

function parseJsonWithComments(source: string): unknown {
  let output = ""
  let blockComment = false
  let lineComment = false
  let quoted = false
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!
    const next = source[index + 1]
    if (lineComment) {
      if (char === "\n" || char === "\r") {
        lineComment = false
        output += char
      }
      else output += " "
      continue
    }
    if (blockComment) {
      if (char === "*" && next === "/") {
        blockComment = false
        output += "  "
        index += 1
      }
      else output += char === "\n" || char === "\r" ? char : " "
      continue
    }
    if (!quoted && char === "/" && next === "/") {
      lineComment = true
      output += "  "
      index += 1
      continue
    }
    if (!quoted && char === "/" && next === "*") {
      blockComment = true
      output += "  "
      index += 1
      continue
    }
    output += char
    if (char === "\"") {
      let backslashes = 0
      for (let previous = index - 1; source[previous] === "\\"; previous -= 1) backslashes += 1
      if (backslashes % 2 === 0) quoted = !quoted
    }
  }
  let withoutTrailingCommas = ""
  quoted = false
  for (let index = 0; index < output.length; index += 1) {
    const char = output[index]!
    if (char === "\"") {
      let backslashes = 0
      for (let previous = index - 1; output[previous] === "\\"; previous -= 1) backslashes += 1
      if (backslashes % 2 === 0) quoted = !quoted
    }
    if (!quoted && char === ",") {
      let next = index + 1
      while (/\s/.test(output[next] ?? "")) next += 1
      if (output[next] === "}" || output[next] === "]") continue
    }
    withoutTrailingCommas += char
  }
  return JSON.parse(withoutTrailingCommas)
}

function resolveTsconfigReference(config: string, reference: string): string | undefined {
  const candidates = reference.startsWith(".") || isAbsolute(reference)
    ? [resolve(dirname(config), reference), resolve(dirname(config), `${reference}.json`), resolve(dirname(config), reference, "tsconfig.json")]
    : [reference, `${reference}/tsconfig.json`]
  for (const candidate of candidates) {
    try {
      const resolved = isAbsolute(candidate) ? candidate : createRequire(config).resolve(candidate)
      if (existsSync(resolved)) return resolved
    }
    catch {
      // Try the next TypeScript-compatible config reference form.
    }
  }
}

function resolveTsconfigProjectReference(config: string, reference: string): string | undefined {
  const path = resolve(dirname(config), reference)
  const file = existsSync(path) && statSync(path).isDirectory() ? resolve(path, "tsconfig.json") : path
  return existsSync(file) && statSync(file).isFile() ? file : undefined
}

async function tsconfigSourcesForPaths(root: string, paths: string[]): Promise<string[]> {
  const pending: string[] = []
  for (const path of paths) {
    let current = statSync(path).isDirectory() ? path : dirname(path)
    while (isPathInside(root, current)) {
      const config = resolve(current, "tsconfig.json")
      if (existsSync(config)) {
        pending.push(config)
        break
      }
      if (current === root) break
      current = dirname(current)
    }
  }

  const sources = new Set<string>()
  while (pending.length) {
    const config = pending.pop()!
    if (sources.has(config)) continue
    sources.add(config)
    try {
      // SAFETY: TypeScript config inheritance reads the optional `extends` field and the project `references` paths.
      const parsed = parseJsonWithComments(await readFile(config, "utf8")) as { extends?: string | string[], references?: Array<{ path?: unknown }> }
      const extended = (Array.isArray(parsed.extends) ? parsed.extends : parsed.extends ? [parsed.extends] : [])
        .map(reference => resolveTsconfigReference(config, reference))
      const projects = (Array.isArray(parsed.references) ? parsed.references : [])
        .map(reference => typeof reference?.path === "string" ? resolveTsconfigProjectReference(config, reference.path) : undefined)
      for (const resolved of [...extended, ...projects]) {
        if (resolved && !sources.has(resolved)) pending.push(resolved)
      }
    }
    catch {
      // The bundler remains responsible for reporting invalid TypeScript configuration.
    }
  }
  return [...sources]
}

/** Retains one build generation's source trees while preserving every module's import base. */
export async function retainProviderOutputSources(options: RetainProviderOutputSourcesOptions): Promise<{
  resolve: (path: string) => string
}> {
  const artifactDir = resolve(options.artifactDir)
  const paths = [...new Set((options.paths ?? []).filter(isAbsolute).map(path => resolve(path)).filter(existsSync))]
  const requestedDirectories = paths.filter(path => statSync(path).isDirectory()).sort((left, right) => right.length - left.length)
  const configuredRoots = [...new Set(options.roots.map(root => resolve(root)).filter(existsSync))]
  const sourceRootByPath = new Map<string, string>()
  const packageRoots = new Set<string>()
  for (const path of paths) {
    const configuredRoot = configuredRoots
      .filter(root => isPathInside(root, path))
      .sort((left, right) => right.length - left.length)[0]
    const pathSegments = configuredRoot ? relative(configuredRoot, path).split(sep) : []
    const nestedInRetainedOutput = pathSegments.includes(".vitehub") || pathSegments.includes("node_modules")
    const discoveredPackageRoot = packageRoot(path)
    const hasNestedPackage = Boolean(configuredRoot && nestedInRetainedOutput && discoveredPackageRoot !== configuredRoot)
    const discoveredSourceRoot = configuredRoot && !hasNestedPackage ? sourceClosureRoot(configuredRoot) : discoveredPackageRoot
    const sourceRoot = boundSourceRootOutsideTemporaryStaging(discoveredSourceRoot, path)
    sourceRootByPath.set(path, sourceRoot)
    if (!configuredRoot || hasNestedPackage) packageRoots.add(sourceRoot)
  }
  for (const root of configuredRoots) {
    sourceRootByPath.set(root, boundSourceRootOutsideTemporaryStaging(sourceClosureRoot(root), root))
  }

  const roots = [...new Set(sourceRootByPath.values())]
  const retainedRoots = new Map<string, string>()
  const retainedPaths = new Map<string, string>()
  const pendingRoots = roots.entries()
  let firstFailure: { error: unknown } | undefined
  const retainNextRoot = async (): Promise<void> => {
    if (firstFailure) return
    const next = pendingRoots.next()
    if (next.done) return
    const [index, root] = next.value
    const requested = paths.filter(path => path !== root && isPathInside(root, path))
    const nestedConfiguredRoots = configuredRoots.filter(path => isPathInside(root, path))
    const importedSources = await traceImportedSources(requested, root, nestedConfiguredRoots, options.aliases)
    const materializedSourcePaths = [...requested, ...importedSources]
    const tsconfigSources = await tsconfigSourcesForPaths(root, materializedSourcePaths)
    materializedSourcePaths.push(...tsconfigSources)
    const governingPackageMetadata = materializedSourcePaths
      .flatMap(path => packageMetadataSourcesForPath(packageRoot(path), path))
    const captureRoot = commonSourceRoot(root, [...importedSources, ...tsconfigSources, ...governingPackageMetadata])
    const retainedContainer = resolve(artifactDir, String(index))
    const retainedRoot = resolve(retainedContainer, relative(captureRoot, root))
    retainedRoots.set(root, retainedRoot)
    const materializedSources = [...new Set([
      ...materializedSourcePaths,
      ...governingPackageMetadata,
      ...materializedSourcePaths.flatMap(path => packageMetadataSourcesForPath(captureRoot, path)),
    ])]
    for (const source of materializedSources.filter(source => !isPathInside(root, source))) {
      retainedPaths.set(source, resolve(retainedContainer, relative(captureRoot, source)))
    }
    const requestedSymlinks = [...new Set([root, ...materializedSources].flatMap(path => symlinkSourcesForRequestedPath(root, path)))]
      .sort((left, right) => relative(root, left).split(sep).length - relative(root, right).split(sep).length)
    const physicalRoot = realpathSync(root)
    materializedSources.push(...requestedSymlinks.flatMap((link) => {
      const physicalTarget = realpathSync(link)
      const target = isPathInside(physicalRoot, physicalTarget) ? resolve(root, relative(physicalRoot, physicalTarget)) : physicalTarget
      return materializedSources
        .filter(source => source !== target && isPathInside(target, source))
        .map(source => resolve(link, relative(target, source)))
    }))
    const configuredOutputClosures = nestedConfiguredRoots.flatMap((configuredRoot) => {
      const segments = relative(root, configuredRoot).split(sep)
      const ignoredIndex = segments.findIndex(segment => ignoredGeneratedDirectories.has(segment))
      if (ignoredIndex === -1 || ignoredIndex === segments.length - 1) return []
      return [resolve(root, ...segments.slice(0, ignoredIndex + 2))]
    })
    const requestedOutputRoots = requested.flatMap((path) => {
      const configuredRoot = nestedConfiguredRoots
        .filter(root => isPathInside(root, path))
        .sort((left, right) => right.length - left.length)[0]
      const scopedRoot = configuredRoot ?? root
      const segments = relative(scopedRoot, path).split(sep)
      const ignoredIndex = segments.findIndex(segment => ignoredSourceDirectories.has(segment))
      if (ignoredIndex === -1) return []
      const generationIndex = ignoredGeneratedDirectories.has(segments[ignoredIndex]!)
        && segments[ignoredIndex + 1]?.endsWith("-generations")
        ? ignoredIndex + 1
        : -1
      const retainedSourcesIndex = generationIndex === ignoredIndex + 1
        ? segments.findIndex((segment, index) => index > generationIndex && (segment === "sources" || segment.endsWith("-sources")))
        : -1
      const generatedOutputIndex = ignoredGeneratedDirectories.has(segments[ignoredIndex]!)
        ? Math.min(ignoredIndex + 1, segments.length - 1)
        : ignoredIndex
      const outputRootIndex = retainedSourcesIndex !== -1
        ? retainedSourcesIndex
        : generationIndex !== -1
          ? Math.min(generationIndex + 1, segments.length - 1)
          : generatedOutputIndex
      return [resolve(scopedRoot, ...segments.slice(0, outputRootIndex + 1))]
    })
    const outsideConfiguredRoots = (path: string): boolean => !nestedConfiguredRoots.some(configuredRoot => isPathInside(configuredRoot, path))
    const referencedSources = nestedConfiguredRoots.length ? materializedSources.filter(outsideConfiguredRoots) : []
    const referencedPackages = new Set(referencedSources.map(source => packageRoot(source))
      .filter(sourcePackage => sourcePackage !== root && isPathInside(root, sourcePackage)))
    const referencedTrees = new Set([...referencedPackages, ...referencedSources])
    const referencedAncestors = new Set<string>()
    for (const tree of [...nestedConfiguredRoots, ...referencedTrees]) {
      for (let directory = tree; isPathInside(root, directory) && !referencedAncestors.has(directory); directory = dirname(directory)) {
        referencedAncestors.add(directory)
        if (directory === root) break
      }
    }
    const referencedSourceSet = new Set(referencedSources)
    const publishedPaths = new Map([...referencedPackages].map(sourcePackage => [sourcePackage, publishedPackagePaths(sourcePackage)]))
    const isReferencedSource = (path: string): boolean => {
      if (referencedAncestors.has(path)) return true
      for (let directory = path; isPathInside(root, directory); directory = dirname(directory)) {
        if (referencedSourceSet.has(directory)) return true
        if (publishedPaths.has(directory)) return isPublishedPackagePath(directory, publishedPaths.get(directory), path)
        if (directory === root) break
      }
      return false
    }
    const nestedDependencyRoots = new Map([...referencedPackages].map(sourcePackage => [
      resolve(retainedRoot, relative(root, sourcePackage), "node_modules"),
      resolve(sourcePackage, "node_modules"),
    ]))
    const temporaryRoot = await mkdtemp(resolve(tmpdir(), "vitehub-provider-sources-"))
    const stagedContainer = resolve(temporaryRoot, "source")
    const stagedRoot = resolve(stagedContainer, relative(captureRoot, root))
    const importedSourcesList = [...importedSources].map(source => resolve(source))
    const importedAncestors = new Set<string>()
    for (const source of importedSourcesList) {
      for (let directory = source; isPathInside(root, directory) && !importedAncestors.has(directory); directory = dirname(directory)) {
        importedAncestors.add(directory)
        if (directory === root) break
      }
    }
    const sortedNestedConfiguredRoots = [...nestedConfiguredRoots].sort((left, right) => right.length - left.length)
    try {
      const shouldCopySource = (resolvedSource: string, isDirectory = true): boolean => {
        if (isPathInside(artifactDir, resolvedSource) || isLocalSecretFile(resolvedSource)) return false
        if (isTransientSourceDirectory(resolvedSource)
          && !requested.some(path => isPathInside(resolvedSource, path) || isPathInside(path, resolvedSource))) return false
        if (resolvedSource !== root
          && isDirectory
          && existsSync(resolve(resolvedSource, ".git"))
          && !requested.some(path => isPathInside(resolvedSource, path) || isPathInside(path, resolvedSource))
          && !importedAncestors.has(resolvedSource)
          && !sortedNestedConfiguredRoots.some(configuredRoot => isPathInside(resolvedSource, configuredRoot))
          && !configuredOutputClosures.some(outputRoot => isPathInside(outputRoot, resolvedSource))) return false
        const nested = relative(root, resolvedSource)
        if (!nested) return true
        if (sortedNestedConfiguredRoots.length && outsideConfiguredRoots(resolvedSource) && !isReferencedSource(resolvedSource)) return false
        const segments = nested.split(sep)
        const dependencyIndex = segments.indexOf("node_modules")
        if (dependencyIndex !== -1) {
          if (dependencyIndex === segments.length - 1 && dirname(resolvedSource) !== root) {
            nestedDependencyRoots.set(resolve(retainedRoot, nested), resolvedSource)
          }
          return false
        }
        const first = segments[0]!
        const containingConfiguredRoot = sortedNestedConfiguredRoots
          .find(configuredRoot => isPathInside(configuredRoot, resolvedSource))
        const scopedSegments = relative(containingConfiguredRoot ?? root, resolvedSource).split(sep)
        const scopedFirst = containingConfiguredRoot ? scopedSegments[0] : first
        if (scopedFirst === ".nuxt") {
          return requested.some(path => isPathInside(resolvedSource, path) || isPathInside(path, resolvedSource))
            || scopedSegments.length === 1
            || (scopedSegments.length === 2 && /^tsconfig(?:\.[^.]+)?\.json$/i.test(scopedSegments[1]!))
        }
        const nestedGeneratedOutput = scopedSegments
          .some(segment => ignoredGeneratedDirectories.has(segment))
        const ignoredIndex = scopedSegments.findIndex(segment => ignoredSourceDirectories.has(segment))
        const packageOutput = scopedSegments[ignoredIndex] === "dist" && !containingConfiguredRoot
          && (ignoredIndex === 0 ? packageRoots.has(root) : referencedPackages.has(resolve(root, ...scopedSegments.slice(0, ignoredIndex))))
        if (nestedGeneratedOutput || (ignoredIndex !== -1 && !packageOutput)) {
          return requested.some(path => isPathInside(resolvedSource, path) || (isPathInside(path, resolvedSource) && !crossesIgnoredDirectory(path, resolvedSource)))
            || importedAncestors.has(resolvedSource)
            || importedSourcesList.some(path => isPathInside(path, resolvedSource))
            || requestedOutputRoots.some(outputRoot => isPathInside(outputRoot, resolvedSource))
            || configuredOutputClosures.some(outputRoot => isPathInside(outputRoot, resolvedSource)
              && !relative(outputRoot, resolvedSource).split(sep).some(segment => ignoredSourceDirectories.has(segment)))
              && !sortedNestedConfiguredRoots.some(configuredRoot => isPathInside(configuredRoot, resolvedSource))
            || sortedNestedConfiguredRoots.some(configuredRoot => isPathInside(resolvedSource, configuredRoot))
        }
        return true
      }
      await copyRetainedSourceTree(root, stagedRoot, (source, isDirectory) => shouldCopySource(resolve(source), isDirectory))
      const escapedMaterializedSources = materializedSources
        .filter(source => !isPathInside(root, source))
        .filter((source, _, sources) => !sources.some(parent => parent !== source
          && isPathInside(parent, source)
          && statSync(parent, { throwIfNoEntry: false })?.isDirectory()))
      for (const source of escapedMaterializedSources) {
        const retainedSource = resolve(stagedContainer, relative(captureRoot, source))
        await mkdir(dirname(retainedSource), { recursive: true })
        const sourceTarget = await unlessGone(() => realpath(source))
        if (sourceTarget) await copyRetainedSourceTree(sourceTarget, retainedSource, path => !isLocalSecretFile(path))
      }
      for (const source of requestedSymlinks) {
        const retainedSource = resolve(stagedRoot, relative(root, source))
        const sourceTarget = await unlessGone(() => realpath(source))
        if (!sourceTarget) continue
        await rm(retainedSource, { force: true, recursive: true })
        await copyRetainedSourceTree(sourceTarget, retainedSource, (candidate, isDirectory) => {
          const physicalCandidate = resolve(candidate)
          const logicalCandidate = resolve(source, relative(sourceTarget, physicalCandidate))
          const retained = materializedSources.some(path => isPathInside(logicalCandidate, path)
            || isPathInside(path, logicalCandidate)
            || isPathInside(physicalCandidate, path)
            || isPathInside(path, physicalCandidate))
          return retained && shouldCopySource(logicalCandidate, isDirectory)
        })
      }
      await rebaseCapturedAbsoluteSourceLinks(stagedContainer, captureRoot, retainedContainer)
      await mkdir(dirname(retainedContainer), { recursive: true })
      try {
        await rename(stagedContainer, retainedContainer)
      }
      catch (error) {
        // SAFETY: Node filesystem failures expose their stable error code through ErrnoException.
        if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error
        await cp(stagedContainer, retainedContainer, { recursive: true })
      }
      const resolveRetainedDependencyTarget = (source: string): string => {
        if (!isPathInside(root, source)) {
          const packageRoot = pnpmStorePackageRoot(captureRoot, source)
          const capturedSource = packageRoot && resolve(retainedContainer, relative(captureRoot, source))
          return capturedSource && existsSync(capturedSource) ? capturedSource : source
        }
        if (relative(root, source).split(sep).includes("node_modules")) return source
        const retainedSource = resolve(retainedRoot, relative(root, source))
        return existsSync(retainedSource) ? retainedSource : source
      }
      for (const dependencies of dependencyRoots(root)) {
        await linkDependencies(dependencies, resolve(retainedRoot, "node_modules"), resolveRetainedDependencyTarget)
      }
      const retainedPnpmPackages = new Set<string>()
      for (const source of materializedSources) {
        const packageRoot = pnpmStorePackageRoot(root, source)
        if (packageRoot && isPathInside(root, packageRoot) && existsSync(packageRoot)) {
          retainedPnpmPackages.add(packageRoot)
        }
      }
      await Promise.all([...retainedPnpmPackages].map(async (source) => {
        const target = resolve(retainedRoot, relative(root, source))
        let directory = dirname(target)
        while (isPathInside(retainedRoot, directory)) {
          try {
            if (lstatSync(directory).isSymbolicLink()) await rm(directory, { force: true, recursive: true })
          }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
          }
          await mkdir(directory, { recursive: true })
          if (directory === retainedRoot) break
          directory = dirname(directory)
        }
        try {
          if (lstatSync(target).isSymbolicLink()) await rm(target, { force: true, recursive: true })
          else if (existsSync(target)) return
        }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
        }
        await cp(realpathSync(source), target, { recursive: true })
      }))
      for (const source of escapedMaterializedSources) {
        const sourceDirectory = statSync(source).isDirectory() ? source : dirname(source)
        for (const dependencies of dependencyRoots(sourceDirectory)) {
          const target = isPathInside(captureRoot, dependencies)
            ? resolve(retainedContainer, relative(captureRoot, dependencies))
            : resolve(retainedContainer, "node_modules")
          await linkDependencies(dependencies, target, resolveRetainedDependencyTarget)
        }
      }
      for (const [target, dependencies] of nestedDependencyRoots) {
        await linkDependencies(dependencies, target, resolveRetainedDependencyTarget)
      }
    }
    finally {
      await rm(temporaryRoot, { force: true, recursive: true })
    }
    await retainNextRoot()
  }
  await Promise.all(Array.from({ length: Math.min(2, roots.length) }, async () => {
    try {
      await retainNextRoot()
    }
    catch (error) {
      firstFailure ??= { error }
    }
  }))
  if (firstFailure) throw firstFailure.error

  const isDependencySource = createDependencySourceCheck(configuredRoots)
  return {
    resolve(path) {
      if (!isAbsolute(path)) return path
      const resolvedPath = resolve(path)
      const requestedDirectory = requestedDirectories.find(directory => isPathInside(directory, resolvedPath)
        && (isDependencySource(directory) || !isDependencySource(resolvedPath)))
      const requestedRoot = sourceRootByPath.get(resolvedPath)
        ?? (requestedDirectory ? sourceRootByPath.get(requestedDirectory) : undefined)
      if (requestedRoot) return resolve(retainedRoots.get(requestedRoot)!, relative(requestedRoot, resolvedPath))
      const retainedPath = retainedPaths.get(resolvedPath)
      if (retainedPath) return retainedPath
      if (isDependencySource(resolvedPath)) return path
      const root = roots.filter(candidate => isPathInside(candidate, resolvedPath)).sort((left, right) => right.length - left.length)[0]
      return root ? resolve(retainedRoots.get(root)!, relative(root, resolvedPath)) : path
    },
  }
}
