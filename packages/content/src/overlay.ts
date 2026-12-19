/*
 * The documents a tenant reads in a collection with `tenants: "override"`: the `published` documents of the base
 * content, and the tenant's own document wherever it has one at the same path. The base runtime reads its published
 * ref through `ContentBaseReader`; a tenant runtime merges that into each revision it reads. `key` names the merged
 * revision, so caches and Comark Sources reload when either side moves. A save of a base document in a tenant writes
 * the whole document, with the base digest it started from in the file metadata `base`.
 */
import type { ContentRevision } from "./collections-runtime.ts"

/** A revision of a ref with the digest of each document path. `overlay` holds the two sides of a tenant's merged revision. */
export interface OpenedRevision {
  revision: ContentRevision
  key: string
  view: Pick<import("@vite-hub/workspace/internal/files").WorkspaceRevisionView, "readFile" | "preload" | "lastChanged">
  files: ReadonlyMap<string, string>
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
}

/** The tenant's revision with each base document at a path that the tenant does not have. */
export function overlayRevision(own: OpenedRevision | undefined, base: ContentBaseRevision): OpenedRevision {
  const files = new Map(base.files)
  for (const [path, digest] of own?.files ?? []) files.set(path, digest)
  const side = (path: string) => own?.files.has(path) ? own.view : base.view
  return {
    revision: own?.revision ?? base.revision,
    key: `${own?.key ?? ""}+${base.revision.id}`,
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
