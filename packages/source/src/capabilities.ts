import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

/** What a Source can do. `reader.capabilities()` returns it, and `vitehub inspect capabilities source` prints it. */
export type SourceCapabilities = {
  /** `read()` and `list()` return the content of each item. */
  readonly files: boolean
  /** `revision()` returns the revision that the reader reads, such as a commit SHA. */
  readonly revision: boolean
  /** `meta()` returns the metadata of an item without its content. */
  readonly meta: boolean
}

/** `file()` and `markdown()` read one local file. */
export const fileSourceCapabilities: SourceCapabilities = defineDriverCapabilities("file", { files: true, revision: false, meta: true }, {
  revision: "A local file has no revision. Each reader reads the file as it is now.",
})

/** `files()` serves the entries that the app passes. */
export const filesSourceCapabilities: SourceCapabilities = defineDriverCapabilities("files", { files: true, revision: false, meta: false }, {
  meta: "files() keeps only the content of each entry. Read the item with `get()`.",
  revision: "files() serves the entries of the app build. It has no revision.",
})

/** `glob()` reads the local files that match its patterns. A server build bundles a literal `glob()` as `files()`, which has no `meta`. */
export const globSourceCapabilities: SourceCapabilities = defineDriverCapabilities("glob", { files: true, revision: false, meta: true }, {
  revision: "Local files have no revision. Each reader lists the files as they are now.",
})

/** `github()` reads a repository at one commit. */
export const githubSourceCapabilities: SourceCapabilities = defineDriverCapabilities("github", { files: true, revision: true, meta: true })

/** `mcpResources()` reads the resources of an MCP server. */
export const mcpResourcesSourceCapabilities: SourceCapabilities = defineDriverCapabilities("mcpResources", { files: true, revision: false, meta: true }, {
  revision: "MCP resources have no revision. Each reader lists the resources as the server returns them now.",
})
