import { AsyncLocalStorage } from "node:async_hooks"

import { createMarkdownParser } from "comark"
import type { ComarkPlugin, MarkdownDocument } from "comark"
import { parseFrontmatter } from "comark/plugins/frontmatter"
import security from "comark/plugins/security"
import { comarkContent, memory } from "comark-content"
import type { CacheDriver, ComarkContent, ContentGetOptions, ContentOptions, ContentPlugin, JsonSchema, ParsedSource, Source as ComarkContentSource } from "comark-content"
import { useSource } from "@vite-hub/source"
import type { Source, SourceItem, SourceName, SourceResult, SourceRevision } from "@vite-hub/source"

import { withComarkFrontmatter } from "./documents.ts"
import { contentErrorDiagnostics } from "./error-diagnostics.ts"
import { addSourcePathLookup } from "./source-paths.ts"
import { withContentSnapshot } from "./snapshots.ts"

import type { ContentDocumentUrl, ContentMarkdownCopy } from "./documents.ts"
import type { ContentSnapshotLoader } from "./snapshots.ts"

export interface ContentSourceOptions {
  prefix?: string
  schema?: JsonSchema
  /**
   * The public URL of each document, such as `/:id` or `/docs/:id`. The id is the document path without its leading
   * slash, such as `guides/start`, and `:<name>` reads a frontmatter value. `defineContent({ seo: { sitemap: true } })`
   * lists the documents of a Source with a `url`.
   */
  url?: ContentDocumentUrl
  /** The display name of the Source, such as its `llms.txt` section. Defaults to the Source name in title case. */
  label?: string
  /**
   * The SEO values of a document, for frontmatter that does not use Content's `seo` field: `{ title, description,
   * noindex, canonical }`. Defaults to `data.seo`, then the `title` and `description` fields. A `noindex` page keeps its
   * Markdown copy, but the sitemap, `llms.txt`, and `list-pages` leave it out.
   */
  seo?: (document: { id: string, key?: string, data: Record<string, unknown> }) => ContentSourceSeo | undefined
  /**
   * The Markdown copy of a page for agents, such as `/docs/kv.md`, when the file needs more than its frontmatter removed.
   * `text` is the whole file. Return a string, or `{ markdown, footer }`: the copy at `<url>.md` ends with `footer`, and
   * `llms-full.txt` and the MCP `get-page` tool leave it out, because their readers see every page. Return null for a
   * page without a copy. Defaults to the title as a heading, the description as a quote, then the body.
   */
  markdown?: (page: ContentSourceMarkdownPage) => ContentSourceMarkdown | null | Promise<ContentSourceMarkdown | null>
}

/** The SEO values of a Source document, from `contentSource(input, { seo })`. */
export interface ContentSourceSeo {
  title?: string
  description?: string
  noindex?: boolean
  canonical?: string
}

/** A Source page that `contentSource(input, { markdown })` renders. */
export interface ContentSourceMarkdownPage {
  /** The document path without its leading slash, such as `docs/kv`. */
  id: string
  /** The Source key of the file, such as `docs/kv.md`. */
  key: string
  /** The page path, such as `/docs/kv`. */
  path: string
  /** The whole file, with its frontmatter. */
  text: string
  title?: string
  description?: string
  /** The public origin, such as `https://example.com`, when it is known. */
  site?: string
}

/** A Markdown copy: the text, or the text and a footer that only the copy at `<url>.md` ends with. */
export type ContentSourceMarkdown = ContentMarkdownCopy

/** The page options of a Source with a `url`. */
export interface ContentSourceRoute {
  url: ContentDocumentUrl
  label?: string
  seo?: ContentSourceOptions["seo"]
  markdown?: ContentSourceOptions["markdown"]
}

type ContentSourceItem = SourceItem<string, unknown, object>
type RuntimeObject = Record<string, unknown>
/** How each load of a Source definition reads one commit, such as the head commit of a `github()` Source. */
export interface ContentSourceCommits {
  /** The commit that the next load reads, or undefined to read the Source as it is. A read outside a load first syncs the head. */
  revision(): Promise<SourceRevision | undefined>
  /** The files of a commit, from the commit cache. */
  files(revision: SourceRevision): Promise<ContentSourceItem[]>
  /** The parsed documents of the commit that the instance serves, as a Comark parsed Source over `origin`. */
  documents(origin: ComarkContentSource): ParsedSource
}
type ContentSourceFactoryOptions = Omit<ContentSourceOptions, keyof ContentSourceRoute> & { commits?: ContentSourceCommits }
type ContentSourceFactory = {
  create(options?: ContentSourceFactoryOptions): ComarkContentSource
}
type ContentSourceState = {
  latestItems?: Map<string, ContentSourceItem>
  latestSequence: number
  nextSequence: number
}
/** A reader with `items()`, such as `useSource(name)`, whose `items()` returns `[error, items]`, or one that returns the items. */
export interface ContentSourceReader {
  items(): Promise<ContentSourceItem[] | SourceResult<ContentSourceItem[]>>
}

export const parsedContentCacheVersion = 5

function versionedContentCache(driver: CacheDriver): CacheDriver {
  return prefixedCacheDriver(driver, `vitehub-content-v${parsedContentCacheVersion}:`)
}

/** The cache options of a tenant's collection instance: a configured driver keeps the tenant's keys under `tenant:<id>:`. */
export function tenantContentCache(cache: ContentOptions["cache"], tenant: string): ContentOptions["cache"] {
  return cache && cache.driver ? { ...cache, driver: prefixedCacheDriver(cache.driver, `tenant:${tenant}:`) } : cache
}

function prefixedCacheDriver(driver: CacheDriver, prefix: string): CacheDriver {
  return {
    getItem: (key, opts) => driver.getItem(`${prefix}${key}`, opts),
    setItem: (key, value, opts) => driver.setItem?.(`${prefix}${key}`, value, opts),
    removeItem: (key, opts) => driver.removeItem?.(`${prefix}${key}`, opts),
    async getKeys(base, opts) {
      const keys = await driver.getKeys(`${prefix}${base}`, opts)
      return keys.filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length))
    },
  }
}

export type ContentSourceInput =
  | Source<string, unknown, object>
  | SourceName
  | ContentSourceReader
  | (() => ContentSourceReader)
  | ComarkContentSource

const contentSourceFactory = Symbol("vitehub.contentSourceFactory")
const contentSourceRouteKey = Symbol("vitehub.contentSourceRoute")
const contentSourceExposureRequired = new WeakSet<ComarkContentSource>()
const namedContentSources = new WeakSet<ComarkContentSource>()
const contentSourceDefinitions = new WeakMap<ComarkContentSource, Source<string, unknown, object>>()
const typedArrayTag = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  Symbol.toStringTag,
)!.get!

function normalizeContentSourcePath(path: unknown = ""): string {
  if (typeof path !== "string") {
    throw contentErrorDiagnostics.CONTENT_R0001({ message: "[vitehub] Content Source paths must be strings." })
  }
  const raw = path.replace(/\\/g, "/")
  const normalized = raw.replace(/^\/+/, "").replace(/\/+$/, "")
  const parts = normalized.split("/").filter(Boolean)
  if (
    !normalized
    || raw.startsWith("/")
    || /^[a-z]:\//i.test(raw)
    || parts.some(part => part === "." || part === "..")
    || parts[0] === ".git"
    || parts[0] === ".vitehub"
  ) {
    throw contentErrorDiagnostics.CONTENT_R0001({ message: `[vitehub] Content Source path escapes the source root: ${path}.` })
  }
  return normalized
}

function contentPath(item: ContentSourceItem): string {
  const path = "path" in item && item.path !== undefined ? item.path : item.key
  return normalizeContentSourcePath(path)
}

function textContent(item: ContentSourceItem): string {
  if (isUint8Array(item.content)) return new TextDecoder().decode(item.content)
  if (item.content !== undefined) return item.content
  if (item.data !== undefined) {
    const serialized = JSON.stringify(item.data)
    if (serialized !== undefined) return serialized
  }
  throw contentErrorDiagnostics.CONTENT_R0002({ message: `[vitehub] contentSource() cannot read ${JSON.stringify(item.key)} as content.` })
}

function isRuntimeFunction(value: unknown): value is Function {
  if (value === null || Object(value) !== value) return false
  try {
    Function.prototype.toString.call(value)
    return true
  } catch {
    return false
  }
}

function isRuntimeObject(value: unknown): value is RuntimeObject {
  return value !== null && Object(value) === value && !isRuntimeFunction(value)
}

function isUint8Array(value: unknown): value is Uint8Array {
  return typedArrayTag.call(value) === "Uint8Array"
}

function isConstructorPrototype(prototype: RuntimeObject): boolean {
  if (!Object.hasOwn(prototype, "constructor")) return false
  const constructor = prototype.constructor
  return isRuntimeFunction(constructor)
    && Object.getOwnPropertyDescriptor(constructor, "prototype")?.value === prototype
    && Function.prototype.toString.call(constructor) !== Function.prototype.toString.call(Object)
}

function hasCallableMethod(value: RuntimeObject, key: string): boolean {
  if (Object.hasOwn(value, key)) {
    return isRuntimeFunction(value[key])
  }

  let prototype = Object.getPrototypeOf(value)
  while (prototype && isConstructorPrototype(prototype)) {
    if (Object.hasOwn(prototype, key)) return isRuntimeFunction(value[key])
    prototype = Object.getPrototypeOf(prototype)
  }
  return false
}

function isSourceName(input: ContentSourceInput): input is SourceName {
  return Object(input) !== input && Object.prototype.toString.call(input) === "[object String]"
}

function isComarkContentSource(input: ContentSourceInput): input is ComarkContentSource {
  return (
    isRuntimeObject(input)
    && hasCallableMethod(input, "getItem")
    && hasCallableMethod(input, "getItemRaw")
    && hasCallableMethod(input, "keys")
  )
}

function isSourceDefinition(input: ContentSourceInput): input is Source<string, unknown, object> {
  return (
    isRuntimeObject(input)
    && hasCallableMethod(input, "getKeys")
    && hasCallableMethod(input, "getItem")
  )
}

function configuredContentSource(input: ComarkContentSource, options: ContentSourceOptions): ComarkContentSource {
  const source: ComarkContentSource = {
    getItem: input.getItem.bind(input),
    getItemRaw: input.getItemRaw.bind(input),
    keys: input.keys.bind(input),
    prefix: options.prefix ?? input.prefix,
    schema: options.schema ?? input.schema,
  }
  if (input.watch) source.watch = input.watch.bind(input)
  return source
}

function getContentSourceFactory(source: ComarkContentSource): ContentSourceFactory | undefined {
  // SAFETY: Only adapters created below define this private symbol, and they store a ContentSourceFactory.
  return (source as ComarkContentSource & { [contentSourceFactory]?: ContentSourceFactory })[contentSourceFactory]
}

function contentSourceOptions(
  defaults: ContentSourceFactoryOptions,
  overrides: ContentSourceFactoryOptions,
): ContentSourceFactoryOptions {
  return {
    prefix: overrides.prefix ?? defaults.prefix,
    schema: overrides.schema ?? defaults.schema,
    commits: overrides.commits ?? defaults.commits,
  }
}

function createContentSourceFactory(
  sourceInput: Source<string, unknown, object> | SourceName | ContentSourceReader | (() => ContentSourceReader),
  defaults: ContentSourceFactoryOptions,
): ContentSourceFactory {
  const state: ContentSourceState = { latestSequence: 0, nextSequence: 0 }
  const factory: ContentSourceFactory = {
    create(overrides = {}) {
      const options = contentSourceOptions(defaults, overrides)
      let itemsPromise: Promise<Map<string, ContentSourceItem>> | undefined

      function loadItems() {
        if (!itemsPromise) {
          const sequence = ++state.nextSequence
          itemsPromise = (async () => {
            const nextItems = new Map<string, ContentSourceItem>()
            const revision = await options.commits?.revision()
            const currentReader = () => isSourceName(sourceInput)
              ? useSource(sourceInput)
              : isSourceDefinition(sourceInput)
                ? useSource(sourceInput)
                : isRuntimeFunction(sourceInput)
                  ? sourceInput()
                  : sourceInput
            for (const item of revision ? await options.commits!.files(revision) : await readerItems(currentReader())) {
              const path = contentPath(item)
              if (nextItems.has(path)) {
                throw contentErrorDiagnostics.CONTENT_R0003({ message: `[vitehub] contentSource() received duplicate content path ${JSON.stringify(path)}.` })
              }
              nextItems.set(path, item)
            }
            if (sequence >= state.latestSequence) {
              state.latestItems = nextItems
              state.latestSequence = sequence
            }
            return nextItems
          })()
        }
        return itemsPromise
      }

      let knownReader: { get(key: string): Promise<SourceResult<ContentSourceItem>> } | undefined
      async function readKnownItem(path: string) {
        const known = state.latestItems?.get(path)
        if (!known || itemsPromise || options.commits) return
        knownReader ??= isSourceName(sourceInput) ? useSource(sourceInput) : isSourceDefinition(sourceInput) ? useSource(sourceInput) : undefined
        if (!knownReader) return
        const [error, item] = await knownReader.get(known.key)
        if (error || contentPath(item) !== path) return
        state.latestItems?.set(path, item)
        return item
      }

      const source: ComarkContentSource = {
        async keys() {
          itemsPromise = undefined
          return [...(await loadItems()).keys()]
        },
        async getItem(key) {
          const path = normalizeContentSourcePath(key)
          const item = await readKnownItem(path) ?? (await loadItems()).get(path)
          if (!item) throw contentErrorDiagnostics.CONTENT_R0004({ message: `[vitehub] contentSource() could not find ${JSON.stringify(key)}.` })
          return textContent(item)
        },
        async getItemRaw(key) {
          const path = normalizeContentSourcePath(key)
          let items = state.latestItems
          if (itemsPromise) {
            try {
              items = await itemsPromise
            } catch (error) {
              if (!items) throw error
            }
          } else if (!items) {
            items = await loadItems()
          }
          const item = items.get(path)
          if (!item) return
          return item.data ?? item.content
        },
      }
      if (options.prefix !== undefined) source.prefix = options.prefix
      if (options.schema !== undefined) source.schema = options.schema
      if (isSourceName(sourceInput)) namedContentSources.add(source)
      if (isSourceDefinition(sourceInput)) contentSourceDefinitions.set(source, sourceInput)
      Object.defineProperty(source, contentSourceFactory, {
        value: {
          create: (overrides = {}) => factory.create(contentSourceOptions(options, overrides)),
        } satisfies ContentSourceFactory,
      })
      return source
    },
  }
  return factory
}

/** The page options that `contentSource(input, { url, label, seo, markdown })` set, if it set a `url`. */
export function contentSourceRoute(input: ContentSourceInput | undefined): ContentSourceRoute | undefined {
  return isRuntimeObject(input) ? Reflect.get(input, contentSourceRouteKey) as ContentSourceRoute | undefined : undefined
}

/** The `url` that `contentSource(input, { url })` set, if any. */
export function contentSourceUrl(input: ContentSourceInput | undefined): ContentDocumentUrl | undefined {
  return contentSourceRoute(input)?.url
}

/** The `@vite-hub/source` Source definition behind an input, if any. */
export function contentSourceDefinition(input: ContentSourceInput): Source<string, unknown, object> | undefined {
  if (isSourceDefinition(input)) return input
  return isComarkContentSource(input) ? contentSourceDefinitions.get(input) : undefined
}

/** Opaque readers may use server credentials; do not infer public access from missing provenance. */
export function contentSourceNeedsExposureChoice(input: ContentSourceInput): boolean {
  if (isSourceDefinition(input)) return input.name === "github"
  if (isComarkContentSource(input)) return contentSourceExposureRequired.has(input)
  return true
}

/** The `name` of the `@vite-hub/source` Source behind an input, such as `glob` or `files`, or undefined for other inputs. */
export function contentSourceKind(input: ContentSourceInput): string | undefined {
  return contentSourceDefinition(input)?.name
}

/**
 * The keys of the `@vite-hub/source` Source behind an input. Unlike the Comark Source's `keys()`, it reads no file
 * content. Inputs without a Source definition have no keys.
 */
export async function contentSourceKeys(input: ContentSourceInput): Promise<string[]> {
  const definition = contentSourceDefinition(input)
  if (!definition) return []
  const [error, keys] = await useSource(definition).keys()
  if (error) throw error.cause ?? error
  return keys
}

function isSourceResult(value: ContentSourceItem[] | SourceResult<ContentSourceItem[]>): value is SourceResult<ContentSourceItem[]> {
  return value.length === 2 && (value[0] === undefined ? Array.isArray(value[1]) : value[1] === undefined)
}

async function readerItems(reader: ContentSourceReader): Promise<ContentSourceItem[]> {
  const result = await reader.items()
  if (!isSourceResult(result)) return result
  const [error, items] = result
  if (error) throw error.cause ?? error
  return items
}

/** Adapt a Source to Comark Content, opening a fresh reader for each definition load. */
export function contentSource(input: ContentSourceInput, options: ContentSourceOptions = {}): ComarkContentSource {
  const inherited = contentSourceRoute(input)
  const { url = inherited?.url, label = inherited?.label, seo = inherited?.seo, markdown = inherited?.markdown, prefix, schema } = options
  const comarkOptions = { prefix, schema }
  if (url !== undefined && !isRuntimeFunction(url) && (String(url) !== url || !url.startsWith("/") || url.startsWith("//"))) {
    throw contentErrorDiagnostics.CONTENT_SOURCE_OPTIONS_INVALID({ problem: `[vitehub] contentSource({ url }) must be a path that starts with /, such as '/:id', or a function, received ${JSON.stringify(url)}.` })
  }
  if ((label !== undefined && (String(label) !== label || !label.trim())) || (seo !== undefined && !isRuntimeFunction(seo)) || (markdown !== undefined && !isRuntimeFunction(markdown))) {
    throw contentErrorDiagnostics.CONTENT_SOURCE_OPTIONS_INVALID({ problem: "[vitehub] contentSource({ label, seo, markdown }) takes label as text, and seo and markdown as functions." })
  }
  if (url === undefined && (label !== undefined || seo !== undefined || markdown !== undefined)) {
    throw contentErrorDiagnostics.CONTENT_SOURCE_OPTIONS_INVALID({ problem: "[vitehub] contentSource({ label, seo, markdown }) needs a url, such as '/:id': they describe the pages of the Source." })
  }
  let source: ComarkContentSource
  if (isComarkContentSource(input)) {
    const factory = getContentSourceFactory(input)
    source = factory
      ? factory.create(comarkOptions)
      : comarkOptions.prefix === undefined && comarkOptions.schema === undefined && url === undefined ? input : configuredContentSource(input, comarkOptions)
  }
  else {
    source = createContentSourceFactory(input, comarkOptions).create()
  }
  if (contentSourceNeedsExposureChoice(input)) contentSourceExposureRequired.add(source)
  if (url !== undefined) {
    const route: ContentSourceRoute = { url, ...label === undefined ? {} : { label }, ...seo ? { seo } : {}, ...markdown ? { markdown } : {} }
    Object.defineProperty(source, contentSourceRouteKey, { value: route })
  }
  return source
}

const markdownExtensions = new Set([".md", ".markdown"])
const unsafeMarkdownTags = ["script", "style", "iframe", "frame", "frameset", "object", "embed", "base", "meta"]

function withMarkdownSecurity(options: ContentOptions["markdown"] = {}): NonNullable<ContentOptions["markdown"]> {
  const plugins = options.plugins ?? []
  if (options.registerDefaultPlugins === false || plugins.some(plugin => plugin.name === "security")) return options
  return { ...options, plugins: [...plugins, security({ blockedTags: unsafeMarkdownTags })] }
}

function validateMarkdownFrontmatter(filepath: string, text: string): string {
  try {
    parseFrontmatter(text)
  }
  catch (error) {
    const reason = String(error instanceof Error ? error.message : error).split("\n")[0]!.trim().replace(/\.$/, "")
    throw contentErrorDiagnostics.CONTENT_R0060({ message: `[vitehub] ${filepath} does not parse: ${reason}.`, cause: error })
  }
  return withComarkFrontmatter(text)
}

const markdownFrontmatter: ContentPlugin = {
  name: "vitehub:markdown-frontmatter",
  setup(context) {
    const addParser = context.addParser.bind(context)
    context.addParser = (extensions, parse) => addParser(extensions, extensions.some(extension => markdownExtensions.has(extension))
      ? ctx => parse({ ...ctx, async read() {
          const text = await ctx.read()
          return typeof text === "string" ? validateMarkdownFrontmatter(ctx.filepath, text) : text
        } })
      : parse)
  },
}

export interface ContentMarkdownDocumentParser {
  isParsing(): boolean
  parse(name: string, path: string, text: string, schema: JsonSchema, marked: boolean): Promise<MarkdownDocument["nodes"]>
  dispose(): Promise<void>
}

const maxReusedParserDocuments = 512

/**
 * Reusable Markdown AST parser for collection `get()` reads. Without custom Comark Content plugins or hooks, parses
 * directly with a lazily initialized `createMarkdownParser` per `marked` flag; with plugins or hooks, reuses a
 * serialized single-document `ComarkContent` instance per `(name, marked)` so plugin and `file:parsed` hooks behave
 * identically while avoiding per-document parser bootstrap.
 */
export function createContentMarkdownParser(sharedOptions: ContentOptions, markedPlugin: ComarkPlugin): ContentMarkdownDocumentParser {
  const hasPlugins = Boolean(sharedOptions.plugins?.some(Boolean))
  const hasHooks = Boolean(sharedOptions.hooks && Object.values(sharedOptions.hooks).some(Boolean))
  let disposed = false

  if (!hasPlugins && !hasHooks) {
    const parsers = new Map<boolean, { parse: ReturnType<typeof createMarkdownParser>, parsesFrontmatter: boolean }>()
    return {
      isParsing: () => false,
      async parse(_name, path, text, _schema, marked) {
        if (disposed) throw contentErrorDiagnostics.CONTENT_PARSER_DISPOSED()
        const dot = path.lastIndexOf(".")
        const extension = dot === -1 ? "" : path.slice(dot).toLowerCase()
        if (!markdownExtensions.has(extension) || !text) return []
        let entry = parsers.get(marked)
        if (!entry) {
          const markdown = marked
            ? { ...sharedOptions.markdown, plugins: [markedPlugin, ...sharedOptions.markdown?.plugins ?? []] }
            : sharedOptions.markdown
          const parsesFrontmatter = markdown?.registerDefaultPlugins !== false || Boolean(markdown.plugins?.some(plugin => plugin.name === "frontmatter"))
          entry = {
            parse: createMarkdownParser({ autoClose: false, ...withMarkdownSecurity(markdown) }),
            parsesFrontmatter,
          }
          parsers.set(marked, entry)
        }
        const body = entry.parsesFrontmatter ? validateMarkdownFrontmatter(path, text) : text
        return (await entry.parse(body)).nodes ?? []
      },
      async dispose() {
        disposed = true
        parsers.clear()
      },
    }
  }

  interface ParserSlot {
    queue: Promise<unknown>
    instance?: ComarkContent
    parsedCount: number
    current: { path: string, text: string, schema: JsonSchema | undefined }
  }
  const slots = new Map<string, ParserSlot>()
  const parsing = new AsyncLocalStorage<boolean>()

  async function resetSlot(slot: ParserSlot): Promise<void> {
    const stale = slot.instance
    if (!stale) return
    slot.instance = undefined
    slot.parsedCount = 0
    await stale.dispose()
  }

  return {
    isParsing: () => parsing.getStore() === true,
    async parse(name, path, text, schema, marked) {
      const key = `${name}:${marked ? "1" : "0"}`
      const nested = parsing.getStore() === true
      let slot = nested ? undefined : slots.get(key)
      if (!slot) {
        slot = { queue: Promise.resolve(), parsedCount: 0, current: { path: "", text: "", schema: undefined } }
        if (!nested) slots.set(key, slot)
      }
      const run = async (): Promise<MarkdownDocument["nodes"]> => {
        if (disposed) throw contentErrorDiagnostics.CONTENT_PARSER_DISPOSED()
        slot.current.path = path
        slot.current.text = text
        slot.current.schema = schema
        if (!slot.instance) {
          const source: ComarkContentSource = {
            get schema() { return slot.current.schema },
            keys: () => [slot.current.path],
            getItem: () => slot.current.text,
            getItemRaw: () => slot.current.text,
          }
          const markdown = marked
            ? { ...sharedOptions.markdown, plugins: [markedPlugin, ...sharedOptions.markdown?.plugins ?? []] }
            : sharedOptions.markdown
          slot.instance = createContentInstance(name, source, { ...sharedOptions, markdown, cache: false, basePath: "/api/content" })
          slot.parsedCount = 0
        }
        try {
          const file = await slot.instance.get(`${name}/${path}`, { fresh: true })
          slot.parsedCount++
          if (slot.instance.status === "created") {
            const manifest: unknown = Reflect.get(slot.instance, "__manifest__")
            const items: unknown = manifest && typeof manifest === "object" ? Reflect.get(manifest, "items") : undefined
            if (items && typeof items === "object") {
              for (const itemPath of Object.keys(items)) Reflect.deleteProperty(items, itemPath)
            }
          }
          return file?.nodes ?? []
        }
        finally {
          if (slot.instance && (nested || slot.instance.status !== "created" || slot.parsedCount >= maxReusedParserDocuments)) {
            await resetSlot(slot)
          }
        }
      }
      if (nested) return await run()
      const next = slot.queue.then(() => parsing.run(true, run))
      slot.queue = next.catch(() => undefined)
      return await next
    },
    async dispose() {
      disposed = true
      await Promise.all([...slots.values()].map(async (slot) => {
        await slot.queue.catch(() => undefined)
        await resetSlot(slot)
      }))
      slots.clear()
    },
  }
}

/**
 * Create the Comark instance of one Source. With `snapshot`, the instance hydrates from the build-time snapshot on its
 * first read and keeps the Source as its origin. With `commits`, the instance serves one commit of a Source definition
 * from the commit cache.
 */
export function createContentInstance(name: string, input: ContentSourceInput, options: ContentOptions, snapshot?: ContentSnapshotLoader, commits?: ContentSourceCommits): ReturnType<typeof comarkContent> {
  const adapted = contentSource(input)
  const source = commits ? getContentSourceFactory(adapted)?.create({ commits }) ?? adapted : adapted
  const devFileCache = globalThis.process?.env?.NODE_ENV === "development" && (namedContentSources.has(adapted) || contentSourceKind(input) === "glob")
  const cache = options.cache === false ? false : commits || devFileCache ? { ...options.cache, driver: memory() }
    : options.cache?.driver ? { ...options.cache, driver: versionedContentCache(options.cache.driver) } : options.cache
  const sourceOptions = options
  const markdown = options.markdown
  const parsesFrontmatter = markdown?.registerDefaultPlugins !== false || markdown.plugins?.some(plugin => plugin.name === "frontmatter")
  options = {
    ...options,
    cache,
    plugins: [...options.plugins ?? [], ...(parsesFrontmatter ? [markdownFrontmatter] : [])].map(plugin => plugin && ({
      ...plugin,
      setup(context) {
        const methods = plugin.setup?.(context)
        if (methods) Object.assign(context, methods)
      },
    })),
  }
  const factory = getContentSourceFactory(source)
  const keys = () => contentSourceKeys(input)
  function create(source: ComarkContentSource | ParsedSource) {
    const instance = comarkContent(name, { ...options, source })
    addSourcePathLookup(instance, sourceOptions)
    return instance
  }
  if (!factory) return create(snapshot ? withContentSnapshot(source, snapshot, keys) : source)

  const loads = new AsyncLocalStorage<ComarkContentSource>()
  const loaded = new WeakSet<ComarkContentSource>()
  let currentSource = source
  let nextSequence = 0
  let currentSequence = 0
  async function load<T>(run: () => Promise<T>): Promise<T> {
    const reader = factory!.create()
    const sequence = ++nextSequence
    const result = await loads.run(reader, run)
    if (loaded.has(reader) && sequence >= currentSequence) {
      currentSource = reader
      currentSequence = sequence
    }
    return result
  }
  const scopedSource: ComarkContentSource = {
    ...source,
    async keys() {
      const reader = loads.getStore() ?? currentSource
      const keys = await reader.keys()
      loaded.add(reader)
      return keys
    },
    getItem: key => (loads.getStore() ?? currentSource).getItem(key),
    getItemRaw: key => (loads.getStore() ?? currentSource).getItemRaw(key),
  }
  const instance = create(snapshot ? withContentSnapshot(scopedSource, snapshot, keys) : commits ? commits.documents(scopedSource) : scopedSource)
  const init = instance.init.bind(instance)
  const refresh = instance.refresh.bind(instance)
  const get = instance.get.bind(instance)
  instance.init = opts => loads.getStore() ? init(opts) : load(() => init(opts))
  instance.refresh = () => load(refresh)
  // SAFETY: The wrapper forwards the key and options without changing the generic document result.
  instance.get = ((key: string, opts?: ContentGetOptions) => load(() => get(key, opts))) as typeof instance.get
  return instance
}
