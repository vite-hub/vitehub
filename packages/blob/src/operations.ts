import { defineOperation, operationAccessAllows, operationSection } from "@vite-hub/internal/operations"
import * as v from "valibot"

import { blobDevMaximumListLimit, blobPutRequestBytes } from "./results.ts"

import type { AnyOperation, OperationDefinition, OperationInit } from "@vite-hub/internal/operations"
import type { BlobDevDeleteResult, BlobDevGetResult, BlobDevHeadResult, BlobDevListResult, BlobDevMediaResult, BlobDevPutResult, BlobDevVariantsResult } from "./runtime/operations.ts"

const runtime = () => import("./runtime/operations.ts")
const blobDeleteBatchLimit = 100

export interface BlobDevBatchDeleteResult {
  processed: number
  pathnames: string[]
  store: string
}

const store = v.optional(v.pipe(v.string(), v.check(name => name.trim() !== "", "Name a store.")))
const pathname = v.pipe(v.string(), v.nonEmpty("Give the pathname of a blob."))
const pathnames = v.pipe(v.array(pathname), v.minLength(1, "Give at least one pathname."), v.maxLength(blobDeleteBatchLimit, `Delete at most ${blobDeleteBatchLimit} blobs at a time.`))

const storeAccess = { scope: (input: { store?: string }) => input.store ?? "default", section: "blob" }

function defineBlobOperation<Input extends { store?: string }, Output>(definition: Omit<OperationInit<Input, Output> & { name: string }, "scope" | "section" | "user">): OperationDefinition<Input, Output> {
  return defineOperation({ ...definition, scope: (input: Input) => storeAccess.scope(input), section: storeAccess.section, user: false })
}

const list = defineBlobOperation<{ cursor?: string, folded?: boolean, limit?: number, prefix?: string, showVitehub?: boolean, store?: string }, BlobDevListResult>({
  description: "List the blobs of a Blob store, one page at a time.",
  input: v.object({
    cursor: v.optional(v.string()),
    folded: v.optional(v.boolean()),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(blobDevMaximumListLimit))),
    prefix: v.optional(v.string()),
    showVitehub: v.optional(v.boolean()),
    store,
  }),
  kind: "read",
  mcp: { catalog: true },
  name: "blob.list",
  run: async (input, ctx) => {
    const result = await (await runtime()).runBlobOperation("list", input) as BlobDevListResult
    return { ...result, stores: result.stores.filter(name => operationAccessAllows(ctx.app.access, operationSection(storeAccess, { store: name }))) }
  },
})

const head = defineBlobOperation<{ pathname: string, store?: string }, BlobDevHeadResult>({
  cli: { positional: ["pathname"] },
  description: "Show the metadata of one blob.",
  input: v.object({ pathname, store }),
  kind: "read",
  mcp: { catalog: true },
  name: "blob.head",
  run: async input => await (await runtime()).runBlobOperation("head", input) as BlobDevHeadResult,
})

const get = defineBlobOperation<{ pathname: string, store?: string }, BlobDevGetResult>({
  cli: { positional: ["pathname"] },
  description: "Download one blob as base64. A blob over 8 MiB is refused.",
  input: v.object({ pathname, store }),
  kind: "read",
  mcp: { catalog: true },
  name: "blob.get",
  run: async input => await (await runtime()).runBlobOperation("get", input) as BlobDevGetResult,
})

const put = defineBlobOperation<{ contentType?: string, data: string, overwrite?: boolean, pathname: string, store?: string }, BlobDevPutResult>({
  cli: { positional: ["pathname"] },
  description: "Upload one file, given as base64, as a blob. A file over 8 MiB is refused. `overwrite: false` refuses to replace a blob that exists.",
  input: v.object({ contentType: v.optional(v.string()), data: v.string(), overwrite: v.optional(v.boolean()), pathname, store }),
  kind: "write",
  mcp: { catalog: true },
  http: { maxBytes: blobPutRequestBytes },
  name: "blob.put",
  run: async input => await (await runtime()).runBlobOperation("put", input) as BlobDevPutResult,
  report: (output, input) => output.created ? `Uploaded ${input.pathname}.` : `Replaced ${input.pathname}.`,
})

const deleteInput = v.pipe(
  v.object({ pathname: v.optional(pathname), pathnames: v.optional(pathnames), store }),
  v.check(
    input => (input.pathname !== undefined) !== (input.pathnames !== undefined),
    "Give either `pathname` or `pathnames`.",
  ),
)

const deleteBlob = defineBlobOperation<{ pathname?: string, pathnames?: string[], store?: string }, BlobDevDeleteResult | BlobDevBatchDeleteResult>({
  cli: { positional: ["pathname"] },
  description: "Delete one blob, or up to 100 blobs with `pathnames`.",
  http: { maxBytes: 1_024 * 1_024 },
  input: deleteInput,
  kind: "destructive",
  mcp: { catalog: true },
  name: "blob.delete",
  // SAFETY: The runtime returns the delete result matching the validated single or batch input.
  run: async input => await (await runtime()).runBlobOperation("delete", input) as BlobDevDeleteResult | BlobDevBatchDeleteResult,
  report: (output) => "pathnames" in output
    ? `Processed ${output.processed} ${output.processed === 1 ? "path" : "paths"} for deletion.`
    : output.deleted ? `Deleted ${output.pathname}.` : `${output.pathname} did not exist.`,
})

const media = defineBlobOperation<{ pathname: string, store?: string }, BlobDevMediaResult>({
  cli: { positional: ["pathname"] },
  description: "Show the media record of one blob: size, dimensions, hash, alt text, focal point, and crops.",
  input: v.object({ pathname, store }),
  kind: "read",
  mcp: { catalog: true },
  name: "blob.media",
  run: async input => await (await runtime()).runBlobOperation("media", input) as BlobDevMediaResult,
})

const variants = defineBlobOperation<{ pathname: string, store?: string }, BlobDevVariantsResult>({
  cli: { positional: ["pathname"] },
  description: "List the cached image variants of one blob and its crop replacements.",
  input: v.object({ pathname, store }),
  kind: "read",
  mcp: { catalog: true },
  name: "blob.variants",
  run: async input => await (await runtime()).runBlobOperation("variants", input) as BlobDevVariantsResult,
})

/** The `blob.*` operations: list, head, get, put, delete, media, and variants. The Console, `vitehub blob`, and agents run them. */
export const blobOperations: readonly AnyOperation[] = [list, head, get, put, deleteBlob, media, variants]

export type { BlobDevDeleteResult, BlobDevGetResult, BlobDevHeadResult, BlobDevListResult, BlobDevMediaResult, BlobDevPutResult, BlobDevVariantsResult }

export { createStandaloneOperationHandler } from "@vite-hub/internal/operations-dev"
