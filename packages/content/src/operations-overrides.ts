/**
 * The operations on a tenant's change to a base document, in a collection with `tenants: "override"`: `content.revert`
 * drops it, and `content.rebase` merges the base changes into it. They act on the tenant that the request resolves to.
 */
import { defineOperation } from "@vite-hub/internal/operations"
import * as v from "valibot"

import { contentRuntime, digest, guard, invalid, leaseOption, metadata, optionalText, saveResult, text, write } from "./operation-helpers.ts"

import type { OperationRunContext } from "@vite-hub/internal/operations"
import type { ContentCollection, ContentWriteOptions } from "./collections-types.ts"
import type { ContentDevRebaseResult, ContentDevSaveResult } from "./results.ts"

const inputSchema = v.strictObject({
  collection: text,
  id: text,
  ifDigest: v.optional(digest),
  lease: v.optional(v.literal("override")),
  message: optionalText,
})

async function target(input: v.InferOutput<typeof inputSchema>, ctx: OperationRunContext): Promise<{ collection: ContentCollection, options: ContentWriteOptions }> {
  const content = await contentRuntime()
  const collection = content.collection(input.collection)
  await guard(content, ctx).allow("write", collection.name, input.id)
  if (collection.kind !== "documents") throw invalid(`Content collection ${JSON.stringify(collection.name)} is a singleton, and only documents() collections have base documents.`, "Revert or rebase documents of a collection defined with documents() and tenants: \"override\".")
  const options: ContentWriteOptions = { metadata: metadata(ctx), ...leaseOption(input.lease, ctx) }
  if (input.ifDigest !== undefined) options.ifDigest = input.ifDigest
  if (input.message !== undefined) options.message = input.message
  return { collection, options }
}

export const revertOperation = defineOperation({
  cli: { positional: ["collection", "id"] },
  description: "Inside a tenant, drop the tenant's override or hide of a base document from the draft, so the draft shows the base document. Pass ifDigest, the current draft digest, to revert only what you read. Fails when the base has no such document.",
  input: inputSchema,
  kind: "write",
  mcp: { catalog: true },
  name: "content.revert",
  scope: () => "edit",
  run: async (input, ctx): Promise<ContentDevSaveResult> => write(ctx, async () => {
    const { collection, options } = await target(input, ctx)
    return saveResult(await collection.revert(input.id, options))
  }),
  section: "content",
  report: () => "Dropped this tenant's change. The draft shows the base document.",
})

export const rebaseOperation = defineOperation({
  cli: { positional: ["collection", "id"] },
  description: "Inside a tenant, merge the base changes since the tenant's override started into it, field by field and the Markdown body word by word, and save the result to the draft. When both sides changed the same part, saves nothing and returns the clashes as conflicts, with the base digest: settle them with content.save and pass it as ifBaseDigest. Fails on a hidden document and when the base has no such document.",
  input: inputSchema,
  kind: "write",
  mcp: { catalog: true },
  name: "content.rebase",
  scope: () => "edit",
  run: async (input, ctx): Promise<ContentDevRebaseResult> => write(ctx, async () => {
    const { collection, options } = await target(input, ctx)
    const result = await collection.rebase(input.id, options)
    return "conflicts" in result ? { base: result.base, collection: collection.name, conflicts: result.conflicts, id: input.id } : saveResult(result.document)
  }),
  section: "content",
  report: output => "conflicts" in output ? "The base and this tenant changed the same parts. Nothing was saved." : "Merged the base changes into this tenant's override on the draft.",
})
