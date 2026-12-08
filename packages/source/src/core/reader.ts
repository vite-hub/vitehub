import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import { sourceError, sourceResultError, sourceUnsupported } from "./errors.ts"
import { decodeSourceContent, normalizeSafeSourcePath, normalizeSourcePath } from "./path.ts"
import { sourceReaderBrand } from "./reader-brand.ts"

import type { SourceCapabilities } from "../capabilities.ts"
import type {
  ReadSourceOptions,
  ReadSourceResult,
  Source,
  SourceContext,
  SourceItem,
  SourceListEntry,
  SourceReader,
  SourceListOptions,
  SourceResult,
  SourceRevision,
} from "./types.ts"

function createSourceContext(name: string, context: Partial<SourceContext> = {}): SourceContext {
  return {
    signal: context.signal,
    revision: context.revision,
    rootDir: context.rootDir || process.cwd(),
    source: context.source || name,
    sourceRootDir: context.sourceRootDir,
    workspace: context.workspace,
  }
}

function createMissingContentError(key: string) {
  return sourceError(`[vitehub] Source item ${JSON.stringify(key)} does not provide readable content.`)
}

function isNestedUnder(path: string, prefix: string) {
  return !prefix || path === prefix || path.startsWith(`${prefix}/`)
}

function createDirectorySet(paths: string[], prefix: string) {
  const directories = new Set<string>()
  const start = prefix ? prefix.length + 1 : 0

  for (const path of paths) {
    const normalized = normalizeSourcePath(path).split("/").filter(Boolean).join("/")
    if (prefix && !normalized.startsWith(`${prefix}/`)) continue
    const end = normalized.indexOf("/", start)
    if (end !== -1) directories.add(normalized.slice(0, end))
  }

  return directories
}

export function createSource<const TSource extends Source>(
  source: TSource,
  context?: Partial<SourceContext>,
): SourceReader<TSource>
export function createSource(source: Source, context?: Partial<SourceContext>) {
  return openSource(() => source, source.name, context, () => source)
}

const maxListLimit = 1000

function compareKeys(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function customCapabilities(source: Source): SourceCapabilities {
  return defineDriverCapabilities(source.name, { files: true, revision: Boolean(source.resolveRevision), meta: Boolean(source.getMeta) }, {
    files: `The Source "${source.name}" reads the content of its items. An item without content fails with SOURCE_FAILED.`,
    meta: `The Source "${source.name}" defines no getMeta().`,
    revision: `The Source "${source.name}" defines no resolveRevision().`,
  })
}

const notLoaded = "The Source has not loaded yet. Call `loadCapabilities()` to read the flags of its loader."

const unloadedCapabilities: SourceCapabilities = defineDriverCapabilities("unknown", { files: false, revision: false, meta: false }, {
  files: notLoaded,
  meta: notLoaded,
  revision: notLoaded,
})

function capabilitiesOf(source: Source): SourceCapabilities {
  return source.capabilities ?? customCapabilities(source)
}

async function attempt<TData>(run: () => Promise<TData>): Promise<SourceResult<TData>> {
  try {
    return [undefined, await run()]
  }
  catch (error) {
    return [sourceResultError(error), undefined]
  }
}

function listLimit(options: SourceListOptions | undefined): number {
  const limit = options?.limit ?? maxListLimit
  if (Number.isInteger(limit) && limit >= 1 && limit <= maxListLimit) return limit
  throw sourceError(`[vitehub] Source list \`limit\` must be a whole number from 1 to ${maxListLimit}. Received ${JSON.stringify(limit)}.`)
}

/**
 * A reader whose Source loads on its first operation, such as the file of a Source name. `known` returns the Source
 * when it is already loaded, so `capabilities` is right on the first read.
 */
export function openSource(load: () => Source | Promise<Source>, name: string, context?: Partial<SourceContext>, known: () => Source | undefined = () => undefined): SourceReader<Source> {
  const ctx = createSourceContext(name, context)
  let revisionPromise: Promise<SourceRevision | undefined> | undefined
  let preparePromise: Promise<void> | undefined

  async function resolveRevision() {
    if (ctx.revision) return ctx.revision
    revisionPromise ||= Promise.resolve(load()).then(source => source.resolveRevision?.(ctx))
    const resolved = await revisionPromise
    if (resolved) ctx.revision = resolved
    return resolved
  }

  async function revision(): Promise<SourceResult<SourceRevision>> {
    const blocked = await unsupported("revision")
    if (blocked) return blocked
    const [error, resolved] = await attempt(resolveRevision)
    if (error) return [error, undefined]
    if (resolved) return [undefined, resolved]
    const source = await load()
    return [sourceUnsupported(capabilitiesOf(source), "revision", `The Source "${source.name}" resolved no revision.`), undefined]
  }

  async function prepared(): Promise<Source> {
    await resolveRevision()
    const source = await load()
    if (!source.prepare) return source
    preparePromise ||= source.prepare(ctx)
    await preparePromise
    return source
  }

  async function keys() {
    return await (await prepared()).getKeys(ctx)
  }

  async function get(key: string): Promise<SourceItem> {
    return await (await prepared()).getItem(key, ctx)
  }

  async function unsupported(operation: keyof SourceCapabilities): Promise<SourceResult<never> | undefined> {
    const [error, source] = await attempt(async () => await load())
    if (error) return [error, undefined]
    const capabilities = capabilitiesOf(source)
    return capabilities[operation] ? undefined : [sourceUnsupported(capabilities, operation), undefined]
  }

  async function list(prefix: string, options: SourceListOptions | undefined) {
    const limit = listLimit(options)
    await prepared()
    const normalizedPrefix = prefix
      ? normalizeSafeSourcePath(prefix, { allowEmpty: true }).split("/").filter(Boolean).join("/")
      : ""
    const sourceKeys = await keys()
    const directories = createDirectorySet(sourceKeys, normalizedPrefix)
    const result = new Map<string, SourceListEntry<string>>()

    for (const directory of directories) {
      result.set(directory, { key: directory, type: "directory" })
    }

    for (const key of sourceKeys) {
      const normalizedKey = normalizeSourcePath(key).split("/").filter(Boolean).join("/")
      if (normalizedKey === normalizedPrefix) continue
      if (!isNestedUnder(normalizedKey, normalizedPrefix)) continue
      const rest = normalizedKey.slice(normalizedPrefix.length).replace(/^\//, "")
      if (rest.includes("/")) continue
      result.delete(normalizedKey)
      result.set(key, { key, type: "file" })
    }

    const entries = [...result.values()].sort((left, right) => compareKeys(left.key, right.key))
    const cursor = options?.cursor
    const start = cursor === undefined ? 0 : entries.findIndex(entry => compareKeys(entry.key, cursor) > 0)
    const items = start === -1 ? [] : entries.slice(start, start + limit)
    const last = items.at(-1)
    return { items, cursor: last && start + limit < entries.length ? last.key : null }
  }

  const reader = {
    [sourceReaderBrand]: true,
    get capabilities() {
      const source = known()
      return source ? capabilitiesOf(source) : unloadedCapabilities
    },
    loadCapabilities: async () => await attempt(async () => capabilitiesOf(await load())),
    revision,
    keys: async () => await attempt(keys),
    get: async (key: string) => await attempt(async () => await get(key)),
    items: async () => await attempt(async () => {
      const source = await prepared()
      if (source.getItems) return await source.getItems(ctx)
      return await Promise.all((await keys()).map(get))
    }),
    async read<TOptions extends ReadSourceOptions | undefined = undefined>(
      key: string,
      options?: TOptions,
    ): Promise<SourceResult<ReadSourceResult<TOptions>>> {
      return await unsupported("files") ?? await attempt(async () => {
        const item = await get(key)
        if (item.content === undefined) throw createMissingContentError(key)
        return decodeSourceContent(item.content, options)
      })
    },
    meta: async (key: string) => await unsupported("meta") ?? await attempt(async () => await (await prepared()).getMeta?.(key, ctx)),
    exists: async (key: string) => await attempt(async () => (await keys()).includes(key)),
    list: async (prefix = "", options?: SourceListOptions) => await attempt(async () => await list(prefix, options)),
  }
  return reader
}
