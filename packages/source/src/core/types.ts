import type { Result } from "@vite-hub/runtime"
import type { Page, PageOptions } from "@vite-hub/runtime/grammar"
import type { SourceCapabilities } from "../capabilities.ts"
import type { SourceErrorCode } from "./errors.ts"

export type SourceContent = string | Uint8Array

export interface ReadSourceOptions {
  encoding?: "utf8" | "binary"
}

export type ReadSourceResult<TOptions extends ReadSourceOptions | undefined = undefined> =
  TOptions extends { encoding: "binary" } ? Uint8Array : string

export interface SourceContext {
  signal?: AbortSignal
  revision?: SourceRevision
  rootDir: string
  sourceRootDir?: string
  source?: string
  workspace?: string
}

export interface SourceCacheOptions {
  maxAge?: number
}

export interface SourceRevision {
  id: string
  immutable: boolean
  ref?: string
}

export interface SourceItem<
  TKey extends string = string,
  TData = unknown,
  TMetadata extends object = object,
> {
  key: TKey
  path?: string
  content?: SourceContent
  data?: TData
  mediaType?: string
  metadata?: TMetadata
}

export interface Source<
  TKey extends string = string,
  TData = unknown,
  TMetadata extends object = object,
> {
  name: string
  /** What the Source can do. A Source without it can read files, and has `revision` and `meta` when it defines their hooks. */
  capabilities?: SourceCapabilities
  cache?: false | SourceCacheOptions
  fingerprint?: unknown
  resolveRevision?(ctx: SourceContext): Promise<SourceRevision | undefined>
  prepare?(ctx: SourceContext): Promise<void>
  getKeys(ctx: SourceContext): Promise<TKey[]>
  hasKey?(key: string, ctx: SourceContext): Promise<boolean>
  getItem(key: TKey, ctx: SourceContext): Promise<SourceItem<TKey, TData, TMetadata>>
  getItems?(ctx: SourceContext): Promise<SourceItem<TKey, TData, TMetadata>[]>
  getMeta?(key: TKey, ctx: SourceContext): Promise<TMetadata | undefined>
}

export interface SourceListEntry<TKey extends string = string> {
  key: TKey
  type: "file" | "directory"
}

declare global {
  interface ViteHubSourceMap {}
}

export interface SourceMap extends ViteHubSourceMap {}

/** Resolve an optional registered name to its loader definition. */
export type RegisteredSource<TName extends SourceName> =
  TName extends keyof ViteHubSourceMap
    ? ViteHubSourceMap[TName] extends Source ? ViteHubSourceMap[TName] : never
    : Source

export type SourceName = [keyof ViteHubSourceMap] extends [never] ? string : Extract<keyof ViteHubSourceMap, string>

type SourceKeyFunction<TSource extends Source> =
  TSource extends unknown ? (key: Parameters<TSource["getItem"]>[0]) => void : never

/** Keys accepted by every possible definition variant. */
export type SourceKey<TSource extends Source = Source> =
  SourceKeyFunction<TSource> extends (key: infer TKey) => void ? Extract<TKey, string> : never
export type SourceEntry<TSource extends Source = Source> = Awaited<ReturnType<TSource["getItem"]>>
type ItemData<TItem> = TItem extends { data?: infer TData } ? TData : never
type ItemMetadata<TItem> = TItem extends { metadata?: infer TMetadata } ? TMetadata : never

export type SourceData<TSource extends Source = Source> = ItemData<SourceEntry<TSource>>
export type SourceMetadata<TSource extends Source = Source> = ItemMetadata<SourceEntry<TSource>>

type SourceMeta<TSource extends Source> = TSource extends unknown
  ? "getMeta" extends keyof TSource
    ? Awaited<ReturnType<NonNullable<TSource["getMeta"]>>> | (undefined extends TSource["getMeta"] ? undefined : never)
    : undefined
  : never

type SourceEntries<TSource extends Source> = TSource extends unknown
  ? "getItems" extends keyof TSource
    ? Awaited<ReturnType<NonNullable<TSource["getItems"]>>> | (undefined extends TSource["getItems"] ? SourceEntry<TSource>[] : never)
    : SourceEntry<TSource>[]
  : never

export interface SourceFile<TKey extends string = string, TMetadata extends object = Record<string, unknown>>
  extends SourceItem<TKey, unknown, TMetadata> {
  content: SourceContent
}

/** File loaders guarantee readable content for every item. */
export interface FileSource<TKey extends string = string, TMetadata extends object = Record<string, unknown>>
  extends Source<TKey, unknown, TMetadata> {
  getItem(key: TKey, ctx: SourceContext): Promise<SourceFile<TKey, TMetadata>>
  getItems?(ctx: SourceContext): Promise<SourceFile<TKey, TMetadata>[]>
}

/** `file()` and `markdown()` return a Source with one item. `key` is the key of that item. */
export interface SingleFileSource<TKey extends string = string, TMetadata extends object = Record<string, unknown>>
  extends FileSource<TKey, TMetadata> {
  name: "file"
  key: TKey
}

/** The result of a reader operation: `[error, data]`. */
export type SourceResult<TData> = Result<TData, SourceErrorCode>

/** The options of `reader.list()`. `limit` is 1 to 1000, and 1000 by default. */
export type SourceListOptions = PageOptions

interface SourceFileMethods<TKey extends string> {
  read<TOptions extends ReadSourceOptions | undefined = undefined>(
    key: TKey,
    options?: TOptions,
  ): Promise<SourceResult<ReadSourceResult<TOptions>>>
  list(prefix?: string, options?: SourceListOptions): Promise<SourceResult<Page<SourceListEntry>>>
}

/**
 * A reader owns one revision and preparation attempt. Create another reader to refresh. Each method returns
 * `[error, data]`. An operation that the Source cannot run returns `SOURCE_OPERATION_UNSUPPORTED`.
 */
export type SourceReader<TSource extends Source = Source> = {
  /**
   * What the loader can do. It never throws. It is right on the first read for a Source value and for a loaded Source
   * file. Before a Source file loads, each flag is `false`: call `loadCapabilities()` to read the real flags.
   */
  readonly capabilities: SourceCapabilities
  /** Loads the Source and returns its capabilities without reading an item. */
  loadCapabilities(): Promise<SourceResult<SourceCapabilities>>
  revision(): Promise<SourceResult<SourceRevision>>
  keys(): Promise<SourceResult<Awaited<ReturnType<TSource["getKeys"]>>>>
  get(key: SourceKey<TSource>): Promise<SourceResult<SourceEntry<TSource>>>
  items(): Promise<SourceResult<SourceEntries<TSource>>>
  meta(key: SourceKey<TSource>): Promise<SourceResult<SourceMeta<TSource>>>
  exists(key: SourceKey<TSource>): Promise<SourceResult<boolean>>
} & (SourceEntry<TSource> extends { content: SourceContent } ? SourceFileMethods<SourceKey<TSource>> : object)
