/*
 * The documents a tenant reads in a collection with `tenants: "override"`: the `published` documents of the base
 * content, and the tenant's own document wherever it has one at the same path. The base runtime reads its published
 * ref through `ContentBaseReader`; a tenant runtime merges that into each revision it reads. `key` names the merged
 * revision, so caches and Comark Sources reload when either side moves. A save of a base document in a tenant writes
 * the whole document, with the base digest it started from in the file metadata `base`. A tenant hides a base document
 * with an empty file at its path whose metadata is `{ hidden: true, base }`: the hide is a draft commit that publishes
 * and rolls back like any edit, and reverting it deletes the file. `openRevision()` keeps hide files out of `files`.
 */
import type { BoundedCache } from "./bounded-cache.ts"
import type { ContentRevision } from "./collections-runtime.ts"

/** A revision of a ref with the digest of each document path. `overlay` holds the two sides of a tenant's merged revision. */
export interface OpenedRevision {
  revision: ContentRevision
  key: string
  view: Pick<import("@vite-hub/workspace/internal/files").WorkspaceRevisionView, "readFile" | "preload" | "lastChanged">
  files: ReadonlyMap<string, string>
  /** The digest of each hide file. */
  hidden?: ReadonlyMap<string, string>
  /** The metadata of each file that has some. */
  metadata?: ReadonlyMap<string, Record<string, unknown>>
  overlay?: { own: OpenedRevision | undefined, base: ContentBaseRevision }
}

/**
 * The `published` documents of the base content in collections with `tenants: "override"`. `view` has the shape of
 * `WorkspaceRevisionView`, declared here so the public types do not require the optional Workspace peer.
 */
export interface ContentBaseRevision {
  revision: ContentRevision
  view: {
    readFile<TOptions extends { encoding?: "utf8" | "binary" } | undefined = undefined>(path: string, options?: TOptions): Promise<TOptions extends { encoding: "binary" } ? Uint8Array : string>
    preload?(paths: readonly string[]): Promise<void>
  }
  files: ReadonlyMap<string, string>
  updatedAt(paths: readonly string[]): Promise<ReadonlyMap<string, string | null>>
}

/** Reads the base content for tenant runtimes. Undefined before the base publishes. */
export interface ContentBaseReader {
  published(): Promise<ContentBaseRevision | undefined>
  /** Calls `listener` with the new revision after the base publishes on this server, until the returned function runs. */
  onPublish(listener: (revision: string) => void): () => void
  /** The base documents at one revision of the base content, for a tenant's merged revision read by its key. */
  revision(id: string): Promise<ContentBaseRevision>
  /** The text that a base document had when its digest was `digest`, from the published history of the base. */
  text(path: string, digest: string): Promise<string | undefined>
}

/** The documents and the hide files of a revision, as `publish()` compares them. */
export function storedFiles(opened: OpenedRevision): ReadonlyMap<string, string> {
  return opened.hidden ? new Map([...opened.files, ...opened.hidden]) : opened.files
}

export function storedDocumentChanged(draft: OpenedRevision | undefined, published: OpenedRevision | undefined, path: string): boolean {
  return draft?.files.get(path) !== published?.files.get(path)
    || draft?.hidden?.get(path) !== published?.hidden?.get(path)
    || draft?.metadata?.get(path)?.base !== published?.metadata?.get(path)?.base
}

/** The file that hides the base document at its path for one tenant. */
export function hideFile(base: string): { content: string, metadata: { hidden: true, base: string } } {
  return { content: "", metadata: { hidden: true, base } }
}

/** Names a tenant's revision merged with one base revision. `head()` returns it and `publish({ ifHead })` compares it. */
export const overlayKey = (own: string | undefined, base: ContentBaseRevision): string => `${own ?? ""}+${base.revision.id}`

/** The tenant's revision with each base document at a path that the tenant does not have. */
export function overlayRevision(own: OpenedRevision | undefined, base: ContentBaseRevision): OpenedRevision {
  const files = new Map([...base.files].filter(([path]) => !own?.hidden?.has(path)))
  for (const [path, digest] of own?.files ?? []) files.set(path, digest)
  const side = (path: string) => own?.files.has(path) ? own.view : base.view
  return {
    revision: own?.revision ?? base.revision,
    key: overlayKey(own?.key, base),
    files,
    overlay: { own, base },
    view: {
      readFile: (path, options) => side(path).readFile(path, options),
      preload: async (paths) => {
        await Promise.all([
          own?.view.preload?.(paths.filter(path => own.files.has(path))),
          base.view.preload?.(paths.filter(path => !own?.files.has(path))),
        ])
      },
    },
  }
}

/** A revision id, or the key of a tenant's merged revision, which `head()` and list pages return. */
export async function openRead(
  revision: string,
  reader: ContentBaseReader | undefined,
  openRevision: (id: string) => Promise<OpenedRevision>,
  overlays: BoundedCache<OpenedRevision>,
): Promise<OpenedRevision> {
  const split = reader ? revision.lastIndexOf("+") : -1
  if (!reader || split < 0) return await openRevision(revision)
  let opened = overlays.get(revision)
  if (!opened) {
    const [own, base] = await Promise.all([split ? openRevision(revision.slice(0, split)) : undefined, reader.revision(revision.slice(split + 1))])
    opened = overlayRevision(own, base)
    overlays.set(revision, opened)
  }
  return opened
}

export async function baseOf(reader: ContentBaseReader | undefined, own: OpenedRevision | undefined, path: string): Promise<{ digest: string | null, base: string } | undefined> {
  if (!reader) return
  const digest = (await reader.published())?.files.get(path) ?? null
  const recorded = own?.metadata?.get(path)?.base
  const base = typeof recorded === "string" ? recorded : digest
  return base === null ? undefined : { digest, base }
}
