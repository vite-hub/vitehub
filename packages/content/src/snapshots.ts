import { jsonRecord, openJsonObject } from "@vite-hub/internal/valibot"
import * as v from "valibot"

import { contentRequestRuntime } from "./tenant-request.ts"
import type { ContentReadAccess } from "./read-gate.ts"
import type { ContentHost } from "./tenant-request.ts"
import type { ComarkContent, ContentFile, Manifest, ParsedSource, Source as ComarkContentSource } from "comark-content"

import type { StoredCommit } from "./commit-cache.ts"
import { parseContentWithoutIndexHooks } from "./source-paths.ts"

/** The index of a snapshot. */
export interface ContentSnapshotIndex {
  /** The keys of the Source definition the snapshot was parsed from. A Source with other keys parses again. */
  keys: string[]
  manifest: Manifest
  /** The shard of each document, by its key in the Source. */
  shards: Record<string, number>
}

/** The index of a commit snapshot of a `github()` Source. */
export interface ContentCommitSnapshotIndex {
  commit: {
    sha: string
    ref: string | null
    /** The Source fingerprint, as the head stores it. A Source with another repository or ref ignores the snapshot. */
    origin: string
  }
}

/**
 * One Content instance's snapshot: the index, and a loader for each shard of parsed documents. Each is JSON text,
 * gzipped and in base64. A server compiles that short string at start, and Cloudflare Workers compile every module of
 * the bundle when an isolate starts, so the snapshot costs startup by its gzip size, not its JSON size.
 */
export interface ContentSnapshot {
  index: string
  shards: Array<() => Promise<string>>
}

/** Loads the snapshot of one Content instance. */
export type ContentSnapshotLoader = () => Promise<ContentSnapshot>

export interface ContentSnapshotTarget {
  name: string
  instance: ComarkContent
  /** The keys of the instance's Source definition. */
  keys: () => Promise<string[]>
  /**
   * For a `github()` Source: resolve and parse the commit of its branch. Undefined without a GitHub token, and a string
   * that says why when the commit does not load or parse.
   */
  commit?: () => Promise<BuiltContentCommit | string | undefined>
}

/** The commit of a `github()` Source that the build parsed. `json` is the text of `commitJson()`. */
export interface BuiltContentCommit {
  sha: string
  ref: string | null
  origin: string
  json: string
}

/** A commit snapshot as the commit cache reads it. `read()` loads and inflates the commit. */
export interface ContentCommitSnapshot {
  sha: string
  ref: string | null
  origin: string
  read: () => Promise<StoredCommit>
}

const SHARD_SIZE = 512 * 1024

let registered: Record<string, ContentSnapshotLoader> | undefined
const targets = new WeakMap<object, ContentSnapshotTarget[]>()

/**
 * Give the next `defineContent()` call the snapshots of its Sources, by instance name. The ViteHub build calls it at the
 * top of `server/content.ts`; you do not call it yourself. An instance uses its snapshot only when its Source is a
 * `files()` Source with the same keys, which is what a build makes of `glob()`.
 */
export function registerContentSnapshots(loaders: Record<string, ContentSnapshotLoader>): void {
  registered = loaders
}

/** The snapshots registered for this `defineContent()` call. Later calls get none. */
export function takeContentSnapshots(): Record<string, ContentSnapshotLoader> | undefined {
  const loaders = registered
  registered = undefined
  return loaders
}

/** Remember which instances of a Content runtime the build may snapshot. */
export function setContentSnapshotTargets(runtime: object, list: ContentSnapshotTarget[]): void {
  targets.set(runtime, list)
}

const contentFileMetaSchema = openJsonObject({
  extension: v.string(),
  hash: v.optional(v.string()),
  key: v.string(),
  kind: v.picklist(["document", "media"]),
  partial: v.boolean(),
  source: v.string(),
  stem: v.string(),
  type: v.string(),
})

const anyParsedContentData = v.custom<ContentFile["data"]>(() => true)

const contentListFileSchema = v.object({
  data: anyParsedContentData,
  meta: contentFileMetaSchema,
  path: v.string(),
})

const contentFileSchema: v.GenericSchema<unknown, ContentFile> = v.object({
  data: anyParsedContentData,
  meta: contentFileMetaSchema,
  nodes: v.array(v.custom<ContentFile["nodes"][number]>(() => true)),
  path: v.string(),
})

const manifestSchema: v.GenericSchema<unknown, Manifest> = v.object({
  items: jsonRecord(contentListFileSchema),
  ref: v.optional(v.string()),
  schemas: v.optional(jsonRecord(jsonRecord(v.unknown()))),
  sources: v.array(v.string()),
  time: v.number(),
})

const contentSnapshotIndexSchema: v.GenericSchema<unknown, ContentSnapshotIndex> = v.object({
  keys: v.array(v.string()),
  manifest: manifestSchema,
  shards: jsonRecord(v.number()),
})

const contentFileArraySchema = v.array(contentFileSchema)

const contentCommitSnapshotIndexSchema = v.object({
  commit: v.optional(v.object({
    origin: v.string(),
    ref: v.nullable(v.string()),
    sha: v.string(),
  })),
})

const storedFileSchema = openJsonObject({
  bytes: v.optional(v.picklist(["utf8", "base64"])),
  key: v.string(),
  text: v.optional(v.string()),
})

const storedCommitSchema: v.GenericSchema<unknown, StoredCommit> = v.object({
  files: v.array(storedFileSchema),
  items: contentFileArraySchema,
  manifest: manifestSchema,
})

/** JSON text gzipped in base64, as the build writes it into the bundle. */
export async function readSnapshotJson<T>(base64: string, schema: v.GenericSchema<unknown, T>): Promise<T> {
  const zlib = globalThis.process?.getBuiltinModule?.("node:zlib")
  const buffer = globalThis.process?.getBuiltinModule?.("node:buffer")
  let raw: unknown
  if (zlib && buffer) {
    raw = JSON.parse(zlib.gunzipSync(buffer.Buffer.from(base64, "base64")).toString())
  }
  else {
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
    raw = await new Response(new Response(bytes).body!.pipeThrough(new DecompressionStream("gzip"))).json()
  }
  return v.parse(schema, raw)
}

function sameKeys(left: string[], right: string[]): boolean {
  const a = left.slice().sort()
  const b = right.slice().sort()
  return a.length === b.length && a.every((key, index) => key === b[index])
}

/**
 * A Comark parsed Source that reads the build-time snapshot and keeps `origin` as its raw Source, so `refresh()` parses
 * the origin again. `keys` lists the keys of the Source definition without reading files. When the snapshot holds
 * other keys, every loader returns null and Comark parses the origin, as it would without a snapshot.
 */
export function withContentSnapshot(origin: ComarkContentSource, load: ContentSnapshotLoader, keys: () => Promise<string[]>): ParsedSource {
  let opened: Promise<{ index: ContentSnapshotIndex, shard: (index: number) => Promise<{ byKey: Map<string, ContentFile>, items: ContentFile[] }> } | null> | undefined
  const open = () => opened ??= (async () => {
    const snapshot = await load()
    const [index, sourceKeys] = await Promise.all([readSnapshotJson(snapshot.index, contentSnapshotIndexSchema), keys()])
    if (!sameKeys(index.keys, sourceKeys)) return null
    const shards = new Map<number, Promise<{ byKey: Map<string, ContentFile>, items: ContentFile[] }>>()
    const shard = (number: number) => {
      let entry = shards.get(number)
      if (!entry) {
        entry = snapshot.shards[number]!().then(async (text) => {
          const items = await readSnapshotJson(text, contentFileArraySchema)
          const byKey = new Map<string, ContentFile>()
          for (const item of items) {
            const itemKey = item.meta.key.slice(item.meta.key.indexOf("/") + 1)
            if (!byKey.has(itemKey)) byKey.set(itemKey, item)
          }
          return { byKey, items }
        }).catch((error: unknown) => {
          shards.delete(number)
          throw error
        })
        shards.set(number, entry)
      }
      return entry
    }
    return { index, shard }
  })().catch((error: unknown) => {
    opened = undefined
    throw error
  })
  return {
    parsed: true,
    origin,
    ...(origin.schema ? { schema: origin.schema } : {}),
    async manifest() {
      return (await open())?.index.manifest
    },
    async get(key) {
      const snapshot = await open()
      const number = snapshot?.index.shards[key]
      if (!snapshot || number === undefined) return
      return (await snapshot.shard(number)).byKey.get(key)
    },
    async snapshot() {
      const snapshot = await open()
      if (!snapshot) return
      const shards = await Promise.all([...new Set(Object.values(snapshot.index.shards))].map(snapshot.shard))
      return { items: shards.flatMap(entry => entry.items), time: snapshot.index.manifest.time }
    },
  }
}

/**
 * Open the commit snapshot of a `github()` Source once. Only the index inflates here. The commit loads on `read()`, so a
 * server whose head moved past the build commit never loads it. Undefined for a snapshot that is not a commit snapshot.
 */
export function openCommitSnapshot(load: ContentSnapshotLoader): () => Promise<ContentCommitSnapshot | undefined> {
  let opened: Promise<ContentCommitSnapshot | undefined> | undefined
  return () => opened ??= (async () => {
    const snapshot = await load()
    const { commit } = await readSnapshotJson(snapshot.index, contentCommitSnapshotIndexSchema)
    const shard = snapshot.shards[0]
    if (!commit || !shard) return
    return { ...commit, read: async () => await readSnapshotJson(await shard(), storedCommitSchema) }
  })()
}

/** The JSON text of one instance's snapshot: its index and its shards. */
export interface BuiltContentSnapshot {
  index: string
  shards: string[]
}

/**
 * Parse every read-only `glob()` or `files()` Source of a Content runtime, as the build does, and the branch commit of
 * each `github()` Source when the build has a GitHub token. Returns each snapshot by instance name, and why an instance
 * has none. A `github()` Source without a token has no snapshot and no warning: the server loads it as it would anyway.
 */
export async function buildContentSnapshots(runtime: ContentHost<ContentReadAccess>): Promise<{ snapshots: Record<string, BuiltContentSnapshot>, skipped: Record<string, string> }> {
  const snapshots: Record<string, BuiltContentSnapshot> = {}
  const skipped: Record<string, string> = {}
  for (const { name, instance, keys: sourceKeys, commit } of targets.get(contentRequestRuntime<ContentReadAccess>(runtime)) ?? []) {
    if (commit) {
      try {
        const built = await commit()
        if (typeof built === "string") skipped[name] = built
        else if (built) {
          const index: ContentCommitSnapshotIndex = { commit: { sha: built.sha, ref: built.ref, origin: built.origin } }
          snapshots[name] = { index: JSON.stringify(index), shards: [built.json] }
        }
      }
      catch (error) {
        skipped[name] = error instanceof Error ? error.message : String(error)
      }
      continue
    }
    try {
      await parseContentWithoutIndexHooks(instance, () => instance.init({ partial: false, ignoreCache: true }))
      const keys = await sourceKeys()
      const { items } = await instance.snapshot()
      const shards: string[] = []
      const shardOf: Record<string, number> = {}
      let shard: string[] = []
      let size = 0
      for (const item of items) {
        const json = JSON.stringify(item)
        if (shard.length && size + json.length > SHARD_SIZE) {
          shards.push(`[${shard.join(",")}]`)
          shard = []
          size = 0
        }
        shard.push(json)
        size += json.length
        shardOf[item.meta.key.slice(name.length + 1)] = shards.length
      }
      if (shard.length) shards.push(`[${shard.join(",")}]`)
      const index: ContentSnapshotIndex = { keys, manifest: await instance.manifest(), shards: shardOf }
      snapshots[name] = { index: JSON.stringify(index), shards }
    }
    catch (error) {
      skipped[name] = error instanceof Error ? error.message : String(error)
    }
  }
  return { snapshots, skipped }
}
